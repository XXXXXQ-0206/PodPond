"""Typed Deployment changes for the isolated PodPond action executor.

The caller supplies the action from an approved, immutable proposal. This
adapter derives every patch from typed fields and Kubernetes evidence.
"""

from __future__ import annotations

import asyncio
import json
import time
from copy import deepcopy
from dataclasses import dataclass
from datetime import UTC, datetime
from decimal import Decimal, DecimalException
from typing import Literal

from kubernetes import client, config
from kubernetes.client.exceptions import ApiException
from kubernetes.utils.quantity import parse_quantity

from app.cluster import REQUEST_TIMEOUT
from app.policy import ClusterPolicy, load_policy

RemediationKind = Literal["increase_memory_limit", "rollback_image", "recover_redis"]
Reconciliation = Literal["unchanged", "desired", "stale"]
ApplyResult = Literal["applied", "already_desired"]

_NAMESPACE = "demo-app"
_ORDER = "order-api"
_REDIS = "redis-store"
_REVISION = "deployment.kubernetes.io/revision"
_MIB = 1024 * 1024
_MIN_MEMORY_MIB = 64
_MAX_MEMORY_MIB = 16384


class RemediationPolicyViolation(ValueError):
    """Kubernetes reported mutations outside the approved scope."""


def remediation_target(
    kind: RemediationKind,
    deployment: str | None = None,
    *,
    policy: ClusterPolicy | None = None,
) -> tuple[str, str]:
    if not isinstance(kind, str) or kind not in {"increase_memory_limit", "rollback_image", "recover_redis"}:
        raise ValueError("Unsupported remediation kind")
    active = policy or load_policy()
    if deployment is not None:
        if not active.supports(kind, deployment):
            raise ValueError("Unsupported remediation target for policy")
        return active.namespace, deployment
    return active.namespace, active.default_deployment(kind)


def _token(value: object) -> bool:
    return (
        isinstance(value, str) and 0 < len(value) <= 256
        and all(character.isprintable() and not character.isspace() for character in value)
    )


def _memory_bytes(value: object) -> Decimal:
    if not _token(value) or len(value) > 32:
        raise ValueError("The live container must have an explicit memory limit")
    try:
        amount = parse_quantity(value)
    except (ValueError, DecimalException) as exc:
        raise ValueError("Invalid Kubernetes memory quantity") from exc
    if not amount.is_finite() or amount <= 0:
        raise ValueError("Invalid Kubernetes memory quantity")
    return amount


@dataclass(frozen=True)
class RollbackSource:
    name: str
    uid: str
    revision: int

    def __post_init__(self) -> None:
        if not _token(self.name) or not _token(self.uid) or type(self.revision) is not int or self.revision < 1:
            raise ValueError("Invalid ReplicaSet source identity")


@dataclass(frozen=True)
class RemediationAction:
    kind: RemediationKind
    namespace: str
    deployment: str
    target_uid: str
    resource_version: str
    before: int | str
    after: int | str
    rollback_source: RollbackSource | None = None

    def __post_init__(self) -> None:
        if (
            not isinstance(self.kind, str)
            or self.kind not in {"increase_memory_limit", "rollback_image", "recover_redis"}
            or not _token(self.namespace)
            or not _token(self.deployment)
            or not _token(self.target_uid)
            or not _token(self.resource_version)
        ):
            raise ValueError("Invalid remediation kind or Deployment identity")
        if self.kind == "recover_redis":
            if type(self.before) is not int or type(self.after) is not int or (self.before, self.after) != (0, 1):
                raise ValueError("Redis recovery is restricted to increasing zero replicas to one")
        elif self.kind == "increase_memory_limit":
            before, after = _memory_bytes(self.before), _memory_bytes(self.after)
            if (
                before >= after
                or not _MIN_MEMORY_MIB * _MIB <= after <= _MAX_MEMORY_MIB * _MIB
                or after % _MIB != 0
                or self.after != f"{int(after) // _MIB}Mi"
            ):
                raise ValueError("The memory limit must increase to a whole Mi value within policy bounds")
        elif (
            not isinstance(self.rollback_source, RollbackSource)
            or not _token(self.before) or not _token(self.after) or self.before == self.after
        ):
            raise ValueError("Image rollback requires different images and a prior ReplicaSet source")
        if self.kind != "rollback_image" and self.rollback_source is not None:
            raise ValueError("Only an image rollback has a ReplicaSet source")

    def validate_policy(self, policy: ClusterPolicy | None = None) -> None:
        active = policy or load_policy()
        rule = active.rule_for(self.deployment)
        if self.namespace != active.namespace or rule is None or not rule.supports(self.kind):
            raise ValueError("Invalid remediation kind or Deployment identity")
        if self.kind == "increase_memory_limit":
            after = _memory_bytes(self.after)
            if not rule.min_memory_mib * _MIB <= after <= rule.max_memory_mib * _MIB:
                raise ValueError("The memory limit must stay within the workload policy bounds")

    def document(self) -> dict:
        source = self.rollback_source
        return {
            "kind": self.kind,
            "namespace": self.namespace,
            "deployment": self.deployment,
            "targetUid": self.target_uid,
            "resourceVersion": self.resource_version,
            "before": self.before,
            "after": self.after,
            "rollbackSource": {"name": source.name, "uid": source.uid, "revision": source.revision} if source else None,
        }

    @classmethod
    def from_document(cls, document: dict, *, policy: ClusterPolicy | None = None) -> RemediationAction:
        try:
            source = document["rollbackSource"]
            action = cls(
                kind=document["kind"], namespace=document["namespace"], deployment=document["deployment"],
                target_uid=document["targetUid"], resource_version=document["resourceVersion"],
                before=document["before"], after=document["after"],
                rollback_source=RollbackSource(**source) if source is not None else None,
            )
        except (KeyError, TypeError) as exc:
            raise ValueError("Invalid remediation action document") from exc
        action.validate_policy(policy)
        if document != action.document():
            raise ValueError("Unexpected remediation action fields")
        return action


def _workload_container(template: client.V1PodTemplateSpec, deployment: str) -> tuple[int, client.V1Container]:
    if not template or not template.spec or not template.spec.containers:
        raise ValueError("Kubernetes response did not contain a Pod template")
    containers = list(template.spec.containers)
    matching = [(index, container) for index, container in enumerate(containers) if container.name == deployment]
    if len(matching) == 1:
        return matching[0]
    if len(containers) == 1:
        return 0, containers[0]
    raise ValueError(f"The Pod template must have a single identifiable container for {deployment}")


def _state(kind: RemediationKind, spec: client.V1DeploymentSpec, deployment: str = _ORDER) -> int | str | None:
    if kind == "recover_redis":
        return spec.replicas
    _, container = _workload_container(spec.template, deployment)
    if kind == "rollback_image":
        return container.image
    return (container.resources.limits or {}).get("memory") if container.resources else None


def _desired(action: RemediationAction, spec: client.V1DeploymentSpec) -> bool:
    value = _state(action.kind, spec, action.deployment)
    if action.kind == "increase_memory_limit" and value is not None:
        return _memory_bytes(value) == _memory_bytes(action.after)
    return value == action.after


def _revision(metadata: client.V1ObjectMeta) -> int:
    raw = (metadata.annotations or {}).get(_REVISION, "")
    return int(raw) if isinstance(raw, str) and raw.isascii() and raw.isdigit() and len(raw) < 20 else 0


def _is_owned(replica_set: client.V1ReplicaSet, workload: client.V1Deployment) -> bool:
    metadata = replica_set.metadata
    return (
        metadata is not None and metadata.namespace == workload.metadata.namespace and metadata.deletion_timestamp is None
        and any(
            owner.controller is True
            and (owner.api_version, owner.kind, owner.name, owner.uid) == (
                "apps/v1", "Deployment", workload.metadata.name, workload.metadata.uid,
            )
            for owner in metadata.owner_references or ()
        )
    )


class InClusterRemediationAdapter:
    """Prepares, previews, and executes the supported changes with CAS semantics."""

    def __init__(
        self, apps: client.AppsV1Api, api_client: client.ApiClient | None = None, *,
        policy: ClusterPolicy | None = None,
    ):
        self._apps = apps
        self._api_client = api_client
        self._policy = policy or load_policy()
        self._namespace = self._policy.namespace

    @classmethod
    def from_in_cluster_service_account(cls, *, policy: ClusterPolicy | None = None) -> InClusterRemediationAdapter:
        configuration = client.Configuration()
        config.load_incluster_config(client_configuration=configuration)
        configuration.retries = 0
        configuration.proxy = None
        api = client.ApiClient(configuration)
        return cls(client.AppsV1Api(api), api, policy=policy)

    @classmethod
    def from_kubeconfig(
        cls, path: str, context: str | None = None, *, policy: ClusterPolicy | None = None,
    ) -> InClusterRemediationAdapter:
        from app.cluster import load_api_client

        api = load_api_client("kubeconfig", path, context)
        return cls(client.AppsV1Api(api), api, policy=policy)

    async def _read(self, deployment: str) -> client.V1Deployment:
        result = await asyncio.to_thread(
            self._apps.read_namespaced_deployment, deployment, self._namespace, _request_timeout=REQUEST_TIMEOUT,
        )
        metadata = result.metadata
        if (
            not metadata or not result.spec or (metadata.namespace, metadata.name) != (self._namespace, deployment)
            or not metadata.uid or not metadata.resource_version
        ):
            raise ValueError("Kubernetes returned an incomplete or different Deployment")
        return result

    async def _previous_image(self, workload: client.V1Deployment) -> tuple[RollbackSource, str]:
        current_revision = _revision(workload.metadata)
        if current_revision <= 1:
            raise ValueError("The Deployment has no known prior revision")
        # Select by controller UID and revision. Never use a ReplicaSet merely
        # because it matches the Deployment's labels or name prefix.
        _, live_container = _workload_container(workload.spec.template, workload.metadata.name)
        current_matches = 0
        prior_revision = 0
        candidates: list[client.V1ReplicaSet] = []
        cursor = None
        for _ in range(10):
            options = {"_continue": cursor} if cursor else {}
            page = await asyncio.to_thread(
                self._apps.list_namespaced_replica_set, self._namespace, limit=100,
                _request_timeout=REQUEST_TIMEOUT, **options,
            )
            for replica_set in page.items:
                if not _is_owned(replica_set, workload):
                    continue
                revision = _revision(replica_set.metadata)
                if revision == current_revision:
                    _, container = _workload_container(replica_set.spec.template, workload.metadata.name)
                    if container.image != live_container.image:
                        raise ValueError("The live image does not match the Deployment revision")
                    current_matches += 1
                if not 0 < revision < current_revision:
                    continue
                if revision > prior_revision:
                    prior_revision, candidates = revision, []
                if revision == prior_revision:
                    candidates.append(replica_set)
            cursor = page.metadata._continue if page.metadata else None
            if not cursor:
                break
        else:
            raise ValueError("ReplicaSet history exceeded the inspection limit")
        if current_matches != 1:
            raise ValueError("A unique current ReplicaSet for the Deployment is required")
        if len(candidates) != 1:
            raise ValueError("A unique ReplicaSet for the prior Deployment revision is required")
        replica_set = candidates[0]
        if not replica_set.spec:
            raise ValueError("The previous ReplicaSet has no Pod template")
        _, container = _workload_container(replica_set.spec.template, workload.metadata.name)
        if not _token(container.image):
            raise ValueError("The previous ReplicaSet has no usable deployment image")
        return RollbackSource(replica_set.metadata.name, replica_set.metadata.uid, prior_revision), container.image

    @staticmethod
    def _validate_writable(kind: RemediationKind, workload: client.V1Deployment) -> None:
        if workload.metadata.deletion_timestamp is not None or workload.spec.paused:
            raise ValueError("A terminating or paused Deployment cannot be remediated")
        if kind != "recover_redis" and (workload.spec.replicas is None or workload.spec.replicas < 1):
            raise ValueError(f"The {workload.metadata.name} Deployment must have at least one desired replica")

    async def prepare(
        self, kind: RemediationKind, *, deployment: str | None = None, memory_mib: int | None = None,
    ) -> RemediationAction:
        namespace, target_deployment = remediation_target(kind, deployment, policy=self._policy)
        rule = self._policy.rule_for(target_deployment)
        assert rule is not None
        if kind == "increase_memory_limit":
            if type(memory_mib) is not int or not rule.min_memory_mib <= memory_mib <= rule.max_memory_mib:
                raise ValueError(
                    f"memory_mib must be an integer between {rule.min_memory_mib} and {rule.max_memory_mib}"
                )
        elif memory_mib is not None:
            raise ValueError("Only a memory limit increase accepts memory_mib")
        workload = await self._read(target_deployment)
        self._validate_writable(kind, workload)
        before = _state(kind, workload.spec, target_deployment)
        source = None
        if kind == "rollback_image":
            source, after = await self._previous_image(workload)
        elif kind == "increase_memory_limit":
            after = f"{memory_mib}Mi"
        else:
            after = 1
        action = RemediationAction(
            kind, namespace, target_deployment, workload.metadata.uid, workload.metadata.resource_version, before,
            after, source,
        )
        action.validate_policy(self._policy)
        return action

    @staticmethod
    def _reconcile(action: RemediationAction, workload: client.V1Deployment) -> Reconciliation:
        metadata = workload.metadata
        if metadata.uid != action.target_uid or metadata.deletion_timestamp is not None:
            return "stale"
        if _desired(action, workload.spec):
            return "desired"
        if (metadata.resource_version == action.resource_version
                and _state(action.kind, workload.spec, action.deployment) == action.before):
            return "unchanged"
        return "stale"

    async def reconcile(self, action: RemediationAction) -> Reconciliation:
        action.validate_policy(self._policy)
        try:
            workload = await self._read(action.deployment)
        except ApiException as exc:
            if exc.status == 404:
                return "stale"
            raise
        return self._reconcile(action, workload)

    @staticmethod
    def _patch_operations(action: RemediationAction, workload: client.V1Deployment) -> list[dict]:
        operations = [
            {"op": "test", "path": "/metadata/uid", "value": action.target_uid},
            {"op": "test", "path": "/metadata/resourceVersion", "value": action.resource_version},
        ]
        if action.kind == "recover_redis":
            # Scale serializes zero replicas as an omitted field. The parent Deployment read checked zero
            # against the same UID and resourceVersion that the patch tests atomically.
            return [*operations, {"op": "add", "path": "/spec/replicas", "value": action.after}]
        index, container = _workload_container(workload.spec.template, action.deployment)
        prefix = f"/spec/template/spec/containers/{index}"
        operations.append({"op": "test", "path": f"{prefix}/name", "value": container.name})
        field = f"{prefix}/image" if action.kind == "rollback_image" else f"{prefix}/resources/limits/memory"
        operations.extend((
            {"op": "test", "path": field, "value": action.before},
            {"op": "replace", "path": field, "value": action.after},
        ))
        return operations

    @staticmethod
    def _verify_response(
        action: RemediationAction, current: client.V1Deployment, result: client.V1Deployment,
    ) -> None:
        metadata = result.metadata
        if (
            not metadata or not result.spec or (metadata.namespace, metadata.name, metadata.uid) != (
                action.namespace, action.deployment, action.target_uid,
            ) or not _desired(action, result.spec)
        ):
            raise RemediationPolicyViolation("Kubernetes returned a different target or did not produce the expected value")
        expected = deepcopy(current.spec)
        _, expected_container = _workload_container(expected.template, action.deployment)
        if action.kind == "increase_memory_limit":
            _, result_container = _workload_container(result.spec.template, action.deployment)
            # The API may canonicalize 1024Mi to 1Gi.
            expected_container.resources.limits["memory"] = result_container.resources.limits["memory"]
        else:
            expected_container.image = action.after
        if expected != result.spec:
            raise RemediationPolicyViolation("Admission introduced an additional Deployment spec change")

    @staticmethod
    def _verify_scale_response(action: RemediationAction, result: client.V1Scale) -> None:
        metadata = result.metadata
        if (
            not metadata or not result.spec or (metadata.namespace, metadata.name, metadata.uid) != (
                action.namespace, action.deployment, action.target_uid,
            ) or result.spec.replicas != action.after
        ):
            raise RemediationPolicyViolation("Kubernetes returned an unexpected scale subresource")

    async def _patch(
        self, action: RemediationAction, current: client.V1Deployment, *, dry_run: bool,
    ) -> None:
        options = {"dry_run": "All"} if dry_run else {}
        scale = action.kind == "recover_redis"
        patch = self._apps.patch_namespaced_deployment_scale if scale else self._apps.patch_namespaced_deployment
        result = await asyncio.to_thread(
            patch,
            action.deployment, action.namespace, self._patch_operations(action, current),
            field_manager="podpond-action-executor", field_validation="Strict",
            _content_type="application/json-patch+json", _request_timeout=REQUEST_TIMEOUT, **options,
        )
        if scale:
            self._verify_scale_response(action, result)
        else:
            self._verify_response(action, current, result)

    async def _preview(self, action: RemediationAction, workload: client.V1Deployment) -> None:
        self._validate_writable(action.kind, workload)
        if action.kind == "rollback_image" and (
            await self._previous_image(workload) != (action.rollback_source, action.after)
        ):
            raise ValueError("The approved image is no longer the verified prior revision")
        await self._patch(action, workload, dry_run=True)

    async def dry_run(self, action: RemediationAction) -> tuple[dict[str, str], ...]:
        action.validate_policy(self._policy)
        workload = await self._read(action.deployment)
        if self._reconcile(action, workload) != "unchanged":
            raise ValueError("The Deployment changed before the server-side dry run")
        await self._preview(action, workload)
        container_name = action.deployment if action.kind == "recover_redis" else _workload_container(
            workload.spec.template, action.deployment,
        )[1].name
        fields = {
            "recover_redis": ("spec:", "  replicas"),
            "rollback_image": ("spec:", "  template:", "    spec:", "      containers:",
                               f"        - name: {container_name}", "          image"),
            "increase_memory_limit": ("spec:", "  template:", "    spec:", "      containers:",
                                      f"        - name: {container_name}", "          resources:",
                                      "            limits:", "              memory"),
        }
        *context, field = fields[action.kind]
        return (
            {"kind": "context", "text": "metadata:"},
            {"kind": "context", "text": f"  namespace: {action.namespace}"},
            {"kind": "context", "text": f"  name: {action.deployment}"},
            {"kind": "context", "text": f"  uid: {json.dumps(action.target_uid)}"},
            {"kind": "context", "text": f"  resourceVersion: {json.dumps(action.resource_version)}"},
            *({"kind": "context", "text": line} for line in context),
            {"kind": "delete", "text": f"{field}: {json.dumps(action.before)}"},
            {"kind": "add", "text": f"{field}: {json.dumps(action.after)}"},
        )

    async def apply(
        self, action: RemediationAction, *, expires_at: datetime | None = None,
    ) -> ApplyResult:
        action.validate_policy(self._policy)
        workload = await self._read(action.deployment)
        state = self._reconcile(action, workload)
        if state == "desired":
            return "already_desired"
        if state != "unchanged":
            raise ValueError("The Deployment changed after approval")
        if expires_at is not None and (expires_at.utcoffset() is None or datetime.now(UTC) >= expires_at):
            raise ValueError("The approved remediation has expired")
        await self._preview(action, workload)
        if expires_at is not None and datetime.now(UTC) >= expires_at:
            raise ValueError("The approved remediation expired during server-side dry run")
        await self._patch(action, workload, dry_run=False)
        return "applied"

    async def wait_ready(self, action: RemediationAction, timeout_seconds: float) -> bool:
        deadline = time.monotonic() + max(0, timeout_seconds)
        while True:
            workload = await self._read(action.deployment)
            metadata, spec, status = workload.metadata, workload.spec, workload.status
            if self._reconcile(action, workload) != "desired":
                raise ValueError("The approved remediation is no longer present on the target")
            replicas = spec.replicas or 0
            if (
                status and metadata.generation and (status.observed_generation or 0) >= metadata.generation
                and replicas > 0 and status.replicas == replicas and status.updated_replicas == replicas
                and (status.available_replicas or 0) >= replicas and (status.ready_replicas or 0) >= replicas
            ):
                return True
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return False
            await asyncio.sleep(min(2, remaining))

    async def close(self) -> None:
        if self._api_client is not None:
            await asyncio.to_thread(self._api_client.close)
