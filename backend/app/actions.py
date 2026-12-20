"""Immutable approval and isolated scale-executor primitives.

The API process receives a read-only adapter. Only the separately deployed
executor process constructs the write adapter using its own ServiceAccount.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import time as monotonic_time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from inspect import signature
from typing import Any, Literal, Protocol
from uuid import uuid4

from kubernetes import client, config
from kubernetes.client.exceptions import ApiException
from app.cluster import REQUEST_TIMEOUT, load_api_client
from app.console import append_audit, enqueue, timeline as router_message
from app.policy import ClusterPolicy, load_policy
from app.remediation import (
    ApplyResult, Reconciliation, RemediationAction, RemediationKind, RemediationPolicyViolation, remediation_target,
)
from app.store import Change, Store, timestamp

_NAMESPACE = "demo-app"
_DEPLOYMENT = "order-api"
_MIN_REPLICAS = 1
_MAX_REPLICAS = 3
_PROPOSAL_TTL = timedelta(minutes=15)
_LEASE_SECONDS = 180
_IMMUTABLE_FIELDS = (
    "id", "threadId", "actor", "namespace", "deployment", "targetUid",
    "resourceVersion", "currentReplicas", "desiredReplicas", "createdAt",
    "expiresAt", "yamlDiff",
)
_REMEDIATION_IMMUTABLE_FIELDS = (
    "id", "threadId", "actor", "action", "createdAt", "expiresAt", "yamlDiff",
)
_REMEDIATION_DISPLAY = {
    "increase_memory_limit": ("k8s_patch_resources", "patch_limit", "提高 order-api 内存上限"),
    "rollback_image": ("k8s_rollback_deployment", "rollback", "回滚 order-api 容器镜像"),
    "recover_redis": ("k8s_scale_deployment", "restore_redis", "恢复 redis-store 副本"),
}


def _remediation_display(kind: str, deployment: str) -> tuple[str, str, str]:
    if kind == "increase_memory_limit":
        return "k8s_patch_resources", "patch_limit", f"提高 {deployment} 内存上限"
    if kind == "rollback_image":
        return "k8s_rollback_deployment", "rollback", f"回滚 {deployment} 容器镜像"
    return "k8s_scale_deployment", "restore_redis", f"恢复 {deployment} 副本"

AuthorizationMode = Literal["manual", "timeout_auto", "full_auto"]
MIN_AUTO_TIMEOUT_SECONDS = 15
MAX_AUTO_TIMEOUT_SECONDS = 3600
DEFAULT_AUTHORIZATION_POLICY: dict[str, Any] = {"mode": "manual", "timeoutSeconds": 60}


def validate_authorization_policy(mode: str, timeout_seconds: int = 60) -> dict[str, Any]:
    """Validate and normalize the 3-tier authorization policy payload."""
    if mode not in {"manual", "timeout_auto", "full_auto"}:
        raise ValueError("Invalid authorization mode")
    if isinstance(timeout_seconds, bool) or not isinstance(timeout_seconds, int):
        raise ValueError("timeoutSeconds must be an integer")
    if not MIN_AUTO_TIMEOUT_SECONDS <= timeout_seconds <= MAX_AUTO_TIMEOUT_SECONDS:
        raise ValueError(
            f"timeoutSeconds must be between {MIN_AUTO_TIMEOUT_SECONDS} and {MAX_AUTO_TIMEOUT_SECONDS}"
        )
    return {"mode": mode, "timeoutSeconds": timeout_seconds}


def _policy_review_schedule(
    policy: dict[str, Any], *, now: datetime | None = None,
) -> tuple[AuthorizationMode, str, str | None]:
    mode = policy.get("mode", "manual")
    if mode not in {"manual", "timeout_auto", "full_auto"}:
        mode = "manual"
    if mode == "manual":
        return "manual", "manual", None
    current = now or datetime.now(UTC)
    if mode == "full_auto":
        return "full_auto", "scheduled", current.isoformat(timespec="milliseconds")
    timeout_sec = int(policy.get("timeoutSeconds", 60))
    timeout_sec = max(MIN_AUTO_TIMEOUT_SECONDS, min(MAX_AUTO_TIMEOUT_SECONDS, timeout_sec))
    return "timeout_auto", "scheduled", (current + timedelta(seconds=timeout_sec)).isoformat(timespec="milliseconds")


def _sync_timeline_approval(change: Change, thread_id: str, approval: dict) -> None:
    items = change.snapshot.get("routerTimeline", [])
    target_id = "approval:" + approval["id"]
    for index, item in enumerate(items):
        if item.get("id") == target_id:
            updated = {**item, "proposal": approval}
            items[index] = updated
            change.emit("router.item", updated, thread_id)
            return


async def set_authorization_policy(
    store: Store,
    mode: AuthorizationMode,
    timeout_seconds: int,
    actor: str,
    *,
    on_updated: Callable[[], None] | None = None,
) -> dict[str, Any]:
    """Persist a new authorization policy and reconcile active pending proposals."""
    policy = validate_authorization_policy(mode, timeout_seconds)
    now = datetime.now(UTC)
    rescheduled = False
    async with store.change() as change:
        change.snapshot["authorizationPolicy"] = policy
        proposals = change.state.setdefault("proposals", {})
        threads_by_id = {t["id"]: t for t in change.snapshot["threads"]}
        updated_threads: dict[str, dict] = {}
        for proposal_id, record in proposals.items():
            if record.get("status") != "pending":
                continue
            current_auto = record.get("autoReviewStatus")
            if current_auto == "locked_manual":
                continue
            thread_id = record.get("threadId")
            thread = threads_by_id.get(thread_id)
            if not thread or (thread.get("pendingApproval") or {}).get("id") != proposal_id:
                continue
            if mode == "manual":
                if current_auto in {"scheduled", "reviewing", "fallback_manual"}:
                    record["reviewPolicy"] = "manual"
                    record["autoReviewStatus"] = "manual"
                    record["autoReviewAt"] = None
                    record.pop("autoReviewLeaseUntil", None)
                    record.pop("autoReviewReason", None)
                    updated_approval = {
                        **(thread.get("pendingApproval") or {}),
                        "reviewPolicy": "manual",
                        "autoReviewStatus": "manual",
                    }
                    updated_approval.pop("autoReviewAt", None)
                    updated_approval.pop("autoReviewReason", None)
                    updated_thread = {**thread, "pendingApproval": updated_approval}
                    updated_threads[thread_id] = updated_thread
                    threads_by_id[thread_id] = updated_thread
                    change.emit("thread.updated", updated_thread, thread_id)
                    _sync_timeline_approval(change, thread_id, updated_approval)
            elif current_auto in {None, "manual", "scheduled"}:
                review_policy, auto_status, auto_at = _policy_review_schedule(policy, now=now)
                record["reviewPolicy"] = review_policy
                record["autoReviewStatus"] = auto_status
                record["autoReviewAt"] = auto_at
                record.pop("autoReviewLeaseUntil", None)
                record.pop("autoReviewReason", None)
                updated_approval = {
                    **(thread.get("pendingApproval") or {}),
                    "reviewPolicy": review_policy,
                    "autoReviewStatus": auto_status,
                }
                if auto_at:
                    updated_approval["autoReviewAt"] = auto_at
                else:
                    updated_approval.pop("autoReviewAt", None)
                updated_approval.pop("autoReviewReason", None)
                updated_thread = {**thread, "pendingApproval": updated_approval}
                updated_threads[thread_id] = updated_thread
                threads_by_id[thread_id] = updated_thread
                change.emit("thread.updated", updated_thread, thread_id)
                _sync_timeline_approval(change, thread_id, updated_approval)
                rescheduled = True
        if updated_threads:
            change.snapshot["threads"] = [
                updated_threads.get(item["id"], item) for item in change.snapshot["threads"]
            ]
        append_audit(
            change, actor=actor, thread_id="", tool="authorization_policy",
            target="console/authorization-policy", risk="POLICY", decision=mode,
            detail=f"权限分级切换为 {mode}（无应答自动复核超时 {policy['timeoutSeconds']}s）",
        )
        change.emit("policy.updated", policy)
    if mode in {"timeout_auto", "full_auto"} and rescheduled and on_updated:
        on_updated()
    return policy


@dataclass(frozen=True)
class ScaleTarget:
    namespace: str
    name: str
    uid: str
    resource_version: str
    replicas: int


@dataclass(frozen=True)
class ScaleProposal:
    id: str
    thread_id: str
    actor: str
    namespace: str
    deployment: str
    target_uid: str
    resource_version: str
    current_replicas: int
    desired_replicas: int
    created_at: str
    expires_at: str
    yaml_diff: tuple[dict[str, str], ...]
    digest: str

    def document(self) -> dict:
        return {
            "id": self.id,
            "threadId": self.thread_id,
            "actor": self.actor,
            "namespace": self.namespace,
            "deployment": self.deployment,
            "targetUid": self.target_uid,
            "resourceVersion": self.resource_version,
            "currentReplicas": self.current_replicas,
            "desiredReplicas": self.desired_replicas,
            "createdAt": self.created_at,
            "expiresAt": self.expires_at,
            "yamlDiff": list(self.yaml_diff),
            "digest": self.digest,
        }


@dataclass(frozen=True)
class RemediationProposal:
    id: str
    thread_id: str
    actor: str
    action: RemediationAction
    created_at: str
    expires_at: str
    yaml_diff: tuple[dict[str, str], ...]
    digest: str

    def document(self) -> dict:
        return {
            "id": self.id,
            "threadId": self.thread_id,
            "actor": self.actor,
            "action": self.action.document(),
            "createdAt": self.created_at,
            "expiresAt": self.expires_at,
            "yamlDiff": list(self.yaml_diff),
            "digest": self.digest,
        }


Proposal = ScaleProposal | RemediationProposal


def _proposal_digest(document: dict) -> str:
    fields = _REMEDIATION_IMMUTABLE_FIELDS if "action" in document else _IMMUTABLE_FIELDS
    content = {key: document[key] for key in fields}
    return hashlib.sha256(json.dumps(
        content, sort_keys=True, separators=(",", ":"), ensure_ascii=True,
    ).encode()).hexdigest()


def _from_document(document: dict) -> ScaleProposal:
    return ScaleProposal(
        id=document["id"], thread_id=document["threadId"], actor=document["actor"],
        namespace=document["namespace"], deployment=document["deployment"],
        target_uid=document["targetUid"], resource_version=document["resourceVersion"],
        current_replicas=document["currentReplicas"], desired_replicas=document["desiredReplicas"],
        created_at=document["createdAt"], expires_at=document["expiresAt"],
        yaml_diff=tuple(document["yamlDiff"]), digest=document["digest"],
    )


def _remediation_from_document(document: dict, *, policy: ClusterPolicy | None = None) -> RemediationProposal:
    return RemediationProposal(
        id=document["id"], thread_id=document["threadId"], actor=document["actor"],
        action=RemediationAction.from_document(document["action"], policy=policy),
        created_at=document["createdAt"], expires_at=document["expiresAt"],
        yaml_diff=tuple(document["yamlDiff"]), digest=document["digest"],
    )


def _valid_diff(diff: object) -> bool:
    return isinstance(diff, (list, tuple)) and 0 < len(diff) <= 64 and all(
        isinstance(item, dict) and item.get("kind") in ("context", "add", "delete")
        and isinstance(item.get("text"), str) and len(item["text"]) <= 500 for item in diff
    )


def _verify_integrity(document: dict) -> bool:
    try:
        created = datetime.fromisoformat(document["createdAt"])
        expires = datetime.fromisoformat(document["expiresAt"])
        return (
            created.utcoffset() is not None
            and expires.utcoffset() is not None
            and timedelta(0) < expires - created <= _PROPOSAL_TTL
            and document.get("digest") == _proposal_digest(document)
        )
    except (KeyError, TypeError, ValueError):
        return False


def verify_proposal(document: dict, *, policy: ClusterPolicy | None = None) -> bool:
    active = policy or load_policy()
    if "action" in document:
        try:
            proposal = _remediation_from_document(document, policy=active)
            proposal.action.validate_policy(active)
        except (KeyError, TypeError, ValueError):
            return False
        return _valid_diff(document.get("yamlDiff")) and _verify_integrity(document)
    if document.get("namespace") != active.namespace:
        return False
    rule = active.rule_for(str(document.get("deployment") or ""))
    if rule is None or not rule.allow_scale:
        return False
    current = document.get("currentReplicas")
    desired = document.get("desiredReplicas")
    if type(current) is not int or type(desired) is not int or not rule.min_replicas <= current < desired <= rule.max_replicas:
        return False
    if not isinstance(document.get("targetUid"), str) or not document["targetUid"]:
        return False
    if not isinstance(document.get("resourceVersion"), str) or not document["resourceVersion"]:
        return False
    return _verify_integrity(document)


class ReadScaleTarget(Protocol):
    async def get_scale_target(self, namespace: str, deployment: str) -> ScaleTarget: ...


class ScalePreviewer(Protocol):
    async def dry_run_scale(self, proposal: ScaleProposal) -> tuple[dict[str, str], ...]: ...


class ScaleExecutorAdapter(ReadScaleTarget, ScalePreviewer, Protocol):
    async def apply_scale(self, proposal: ScaleProposal) -> None: ...

    async def wait_ready(self, proposal: ScaleProposal, timeout_seconds: float) -> bool: ...


class RemediationPreviewer(Protocol):
    async def preview_remediation(
        self, kind: RemediationKind, *, deployment: str | None = None, memory_mib: int | None = None,
    ) -> tuple[RemediationAction, tuple[dict[str, str], ...]]: ...


class RemediationExecutorAdapter(Protocol):
    async def reconcile(self, action: RemediationAction) -> Reconciliation: ...

    async def apply(self, action: RemediationAction, *, expires_at: datetime) -> ApplyResult: ...

    async def wait_ready(self, action: RemediationAction, timeout_seconds: float) -> bool: ...


class InClusterScaleExecutorAdapter:
    """Narrow writer used only by a dedicated pod with the scale-executor Role."""

    def __init__(
        self, apps: client.AppsV1Api, core: client.CoreV1Api, api_client: client.ApiClient,
        *, policy: ClusterPolicy | None = None,
    ):
        self._apps = apps
        self._core = core
        self._api_client = api_client
        self._policy = policy or load_policy()

    @classmethod
    def from_in_cluster_service_account(cls, *, policy: ClusterPolicy | None = None) -> "InClusterScaleExecutorAdapter":
        configuration = client.Configuration()
        config.load_incluster_config(client_configuration=configuration)
        configuration.retries = 0
        configuration.proxy = None
        api = client.ApiClient(configuration)
        return cls(client.AppsV1Api(api), client.CoreV1Api(api), api, policy=policy)

    @classmethod
    def from_kubeconfig(
        cls, path: str, context: str | None = None, *, policy: ClusterPolicy | None = None,
    ) -> "InClusterScaleExecutorAdapter":
        api = load_api_client("kubeconfig", path, context)
        return cls(client.AppsV1Api(api), client.CoreV1Api(api), api, policy=policy)

    async def _scale(self, namespace: str | None = None, deployment: str | None = None) -> client.V1Scale:
        target_ns = namespace or self._policy.namespace
        target_dep = deployment or self._policy.default_deployment("scale")
        return await asyncio.to_thread(
            self._apps.read_namespaced_deployment_scale,
            target_dep, target_ns, _request_timeout=REQUEST_TIMEOUT,
        )

    async def get_scale_target(self, namespace: str, deployment: str) -> ScaleTarget:
        if namespace != self._policy.namespace or not self._policy.supports("scale", deployment):
            raise ValueError(f"The executor is restricted to allowed scale targets in {self._policy.namespace}")
        result = await self._scale(namespace, deployment)
        metadata = result.metadata
        if not metadata or metadata.namespace != namespace or metadata.name != deployment:
            raise ValueError("Kubernetes returned a different scale target")
        replicas = result.spec.replicas if result.spec and result.spec.replicas is not None else 0
        return ScaleTarget(namespace, deployment, metadata.uid or "", metadata.resource_version or "", replicas)

    @staticmethod
    def _request_body(proposal: ScaleProposal, *, policy: ClusterPolicy | None = None) -> dict:
        if not verify_proposal(proposal.document(), policy=policy):
            raise ValueError("The immutable scale proposal failed its integrity check")
        return {
            "metadata": {
                "name": proposal.deployment,
                "namespace": proposal.namespace,
                "uid": proposal.target_uid,
                "resourceVersion": proposal.resource_version,
            },
            "spec": {"replicas": proposal.desired_replicas},
        }

    async def dry_run_scale(self, proposal: ScaleProposal) -> tuple[dict[str, str], ...]:
        target = await self.get_scale_target(proposal.namespace, proposal.deployment)
        if (target.uid, target.resource_version, target.replicas) != (
            proposal.target_uid, proposal.resource_version, proposal.current_replicas,
        ):
            raise ValueError("The Deployment changed before the server-side dry run")
        result = await asyncio.to_thread(
            self._apps.patch_namespaced_deployment_scale,
            proposal.deployment, proposal.namespace, self._request_body(proposal, policy=self._policy),
            dry_run="All", field_manager="podpond-action-executor",
            field_validation="Strict", _content_type="application/merge-patch+json",
            _request_timeout=REQUEST_TIMEOUT,
        )
        metadata = result.metadata
        replicas = result.spec.replicas if result.spec else None
        if (
            not metadata or metadata.uid != proposal.target_uid
            or metadata.namespace != proposal.namespace or metadata.name != proposal.deployment
            or replicas != proposal.desired_replicas
        ):
            raise ValueError("The Kubernetes dry-run response did not match the proposal")
        return (
            {"kind": "context", "text": f"metadata.namespace: {proposal.namespace}"},
            {"kind": "context", "text": f"metadata.name: {proposal.deployment}"},
            {"kind": "context", "text": f"metadata.uid: {proposal.target_uid}"},
            {"kind": "context", "text": f"metadata.resourceVersion: {proposal.resource_version}"},
            {"kind": "delete", "text": f"spec.replicas: {proposal.current_replicas}"},
            {"kind": "add", "text": f"spec.replicas: {proposal.desired_replicas}"},
        )

    async def apply_scale(self, proposal: ScaleProposal) -> None:
        target = await self.get_scale_target(proposal.namespace, proposal.deployment)
        if (target.uid, target.resource_version, target.replicas) != (
            proposal.target_uid, proposal.resource_version, proposal.current_replicas,
        ):
            raise ValueError("The Deployment changed after approval")
        result = await asyncio.to_thread(
            self._apps.patch_namespaced_deployment_scale,
            proposal.deployment, proposal.namespace, self._request_body(proposal, policy=self._policy),
            field_manager="podpond-action-executor", field_validation="Strict",
            _content_type="application/merge-patch+json", _request_timeout=REQUEST_TIMEOUT,
        )
        metadata = result.metadata
        replicas = result.spec.replicas if result.spec else None
        if not metadata or metadata.uid != proposal.target_uid or replicas != proposal.desired_replicas:
            raise ValueError("The Kubernetes scale response did not match the approved proposal")

    async def wait_ready(self, proposal: ScaleProposal, timeout_seconds: float) -> bool:
        deadline = monotonic_time.monotonic() + max(0, timeout_seconds)
        while True:
            workload = await asyncio.to_thread(
                self._apps.read_namespaced_deployment,
                proposal.deployment, proposal.namespace, _request_timeout=REQUEST_TIMEOUT,
            )
            if (workload.metadata.namespace, workload.metadata.name, workload.metadata.uid) != (
                proposal.namespace, proposal.deployment, proposal.target_uid,
            ):
                raise ValueError("The Deployment identity changed during health verification")
            status = workload.status
            if (status and (status.observed_generation or 0) >= (workload.metadata.generation or 0)
                    and workload.spec and workload.spec.replicas == proposal.desired_replicas
                    and (status.available_replicas or 0) >= proposal.desired_replicas):
                return True
            if monotonic_time.monotonic() >= deadline:
                return False
            await asyncio.sleep(min(2, deadline - monotonic_time.monotonic()))

    async def close(self) -> None:
        await asyncio.to_thread(self._api_client.close)


class ApprovalService:
    """Creates, approves, and rejects immutable proposals using the durable projection."""

    def __init__(self, store: Store, reader: ReadScaleTarget, previewer: ScalePreviewer,
                 remediation: RemediationPreviewer | None = None,
                 on_proposal_persisted: Callable[[str], None] | None = None,
                 *, policy: ClusterPolicy | None = None,
                 webhook_notifier: Any = None):
        self.store = store
        self.reader = reader
        self.previewer = previewer
        self.remediation = remediation
        self._on_proposal_persisted = on_proposal_persisted
        self._policy = policy or load_policy()
        self._webhook_notifier = webhook_notifier

    def set_on_proposal_persisted(self, callback: Callable[[str], None] | None) -> None:
        self._on_proposal_persisted = callback

    async def propose_scale(
        self, thread_id: str, desired_replicas: int, actor: str,
        *, deployment: str | None = None, message: str | None = None,
    ) -> dict:
        if not isinstance(desired_replicas, int) or isinstance(desired_replicas, bool):
            raise ValueError("Replica count must be an integer")
        namespace = self._policy.namespace
        target_deployment = deployment or self._policy.default_deployment("scale")
        rule = self._policy.rule_for(target_deployment)
        if rule is None or not rule.allow_scale:
            raise ValueError("Scale target is outside the approved workload")
        if not rule.min_replicas < desired_replicas <= rule.max_replicas:
            raise ValueError(f"Replica count is outside the configured {target_deployment} bounds")
        if not thread_id or len(thread_id) > 64 or not actor or len(actor) > 256:
            raise ValueError("Invalid proposal identity")
        self._validate_thread(self._thread(await self.store.snapshot(), thread_id), namespace, target_deployment)
        target = await self.reader.get_scale_target(namespace, target_deployment)
        if (target.namespace, target.name) != (namespace, target_deployment):
            raise ValueError("Scale target is outside the approved workload")
        if not target.uid or not target.resource_version:
            raise ValueError("Kubernetes did not provide a stable target identity")
        if not rule.min_replicas <= target.replicas <= rule.max_replicas:
            raise ValueError("Live replicas are outside the configured bounds")
        if target.replicas >= desired_replicas:
            raise ValueError("The target already has at least the requested replica count")

        created = datetime.now(UTC)
        body = {
            "id": "proposal-" + uuid4().hex,
            "threadId": thread_id,
            "actor": actor,
            "namespace": namespace,
            "deployment": target_deployment,
            "targetUid": target.uid,
            "resourceVersion": target.resource_version,
            "currentReplicas": target.replicas,
            "desiredReplicas": desired_replicas,
            "createdAt": created.isoformat(timespec="milliseconds"),
            "expiresAt": (created + _PROPOSAL_TTL).isoformat(timespec="milliseconds"),
            "yamlDiff": [],
        }
        body["digest"] = _proposal_digest(body)
        proposal = _from_document(body)
        diff = await self.previewer.dry_run_scale(proposal)
        approval = {
            "id": proposal.id,
            "title": f"将 {target_deployment} 扩容到 {desired_replicas} 个副本",
            "toolName": "k8s_scale_deployment",
            "riskLevel": "HIGH_RISK",
            "targetResource": f"deployment/{target_deployment}",
            "reason": f"对 {namespace}/{target_deployment} 执行经过版本校验的副本数变更。",
            "resolutionType": "scale",
        }
        return await self._persist(body, diff, approval, namespace, target_deployment, message=message)

    async def propose_remediation(
        self, thread_id: str, kind: RemediationKind, actor: str,
        *, deployment: str | None = None, memory_mib: int | None = None,
        message: str | None = None,
    ) -> dict:
        """Preview a proposed action for an operator or trusted internal service."""
        if self.remediation is None:
            raise ValueError("Remediation approval is disabled")
        if not thread_id or len(thread_id) > 64 or not actor or len(actor) > 256:
            raise ValueError("Invalid proposal identity")
        namespace, target_deployment = remediation_target(kind, deployment, policy=self._policy)
        self._validate_thread(self._thread(await self.store.snapshot(), thread_id), namespace, target_deployment)
        preview_kwargs: dict[str, Any] = {"memory_mib": memory_mib}
        if deployment is not None:
            params = signature(self.remediation.preview_remediation).parameters
            if "deployment" in params or any(p.kind == p.VAR_KEYWORD for p in params.values()):
                preview_kwargs["deployment"] = deployment
        action, diff = await self.remediation.preview_remediation(kind, **preview_kwargs)
        if (action.kind, action.namespace, action.deployment) != (kind, namespace, target_deployment):
            raise ValueError("The executor returned a different remediation action")
        if kind == "increase_memory_limit" and action.after != f"{memory_mib}Mi":
            raise ValueError("The executor returned a different memory limit")

        created = datetime.now(UTC)
        body = {
            "id": "proposal-" + uuid4().hex,
            "threadId": thread_id,
            "actor": actor,
            "action": action.document(),
            "createdAt": created.isoformat(timespec="milliseconds"),
            "expiresAt": (created + _PROPOSAL_TTL).isoformat(timespec="milliseconds"),
        }
        tool, resolution, title = _remediation_display(kind, target_deployment)
        details = {
            "increase_memory_limit": f"将内存上限从 {action.before} 提高到 {action.after}。",
            "rollback_image": f"将 {target_deployment} 镜像切换到上一个 Deployment 修订记录中的镜像。",
            "recover_redis": f"将无副本的 {target_deployment} Deployment 恢复到一个副本。",
        }
        approval = {
            "id": body["id"], "title": title, "toolName": tool, "resolutionType": resolution,
            "riskLevel": "HIGH_RISK", "targetResource": f"deployment/{target_deployment}", "reason": details[kind],
        }
        if kind == "increase_memory_limit":
            approval["memoryLimit"] = action.after
        return await self._persist(body, diff, approval, namespace, target_deployment, message=message)

    async def _persist(self, body: dict, diff: tuple[dict[str, str], ...], approval: dict,
                       namespace: str, deployment: str, *, message: str | None = None) -> dict:
        if not _valid_diff(diff):
            raise ValueError("The executor returned an invalid server-side dry-run diff")
        body["yamlDiff"] = [{"kind": row["kind"], "text": row["text"]} for row in diff]
        body["digest"] = _proposal_digest(body)
        proposal_id, thread_id = body["id"], body["threadId"]
        review_policy = "manual"
        async with self.store.change() as change:
            thread = self._thread(change.snapshot, thread_id)
            self._validate_thread(thread, namespace, deployment)
            policy = change.snapshot.get("authorizationPolicy") or DEFAULT_AUTHORIZATION_POLICY
            review_policy, auto_status, auto_at = _policy_review_schedule(policy)
            approval_doc = {
                **approval,
                "yamlDiff": body["yamlDiff"],
                "reviewPolicy": review_policy,
                "autoReviewStatus": auto_status,
                **({"autoReviewAt": auto_at} if auto_at else {}),
            }
            if message:
                router_message(change, thread_id, message, user=True, actor=body["actor"])
            change.state.setdefault("proposals", {})[proposal_id] = {
                **body,
                "status": "pending",
                "reviewer": None,
                "decisionAt": None,
                "reviewPolicy": review_policy,
                "autoReviewStatus": auto_status,
                "autoReviewAt": auto_at,
            }
            thread = {**thread, "status": "pending_approval", "pendingApproval": approval_doc,
                      "taskState": None, "outcome": None}
            change.snapshot["threads"] = [
                thread if item["id"] == thread_id else item for item in change.snapshot["threads"]
            ]
            change.emit("thread.updated", thread, thread_id)
            change.emit("approval.required", {"threadId": thread_id}, thread_id)
            timeline = {
                "id": "approval:" + proposal_id, "kind": "approval", "timestamp": timestamp(),
                "threadId": thread_id, "workerId": thread["workerId"], "proposal": approval_doc,
                "status": "pending",
            }
            change.snapshot["routerTimeline"] = [*change.snapshot["routerTimeline"][-499:], timeline]
            change.emit("router.item", timeline, thread_id)
        if self._webhook_notifier is not None:
            self._webhook_notifier.notify(
                "pending_proposal",
                approval["title"],
                approval["reason"],
                target=f"{namespace}/{deployment}",
                thread_id=thread_id,
                proposal_id=proposal_id,
                mode=review_policy,
            )
        if review_policy in {"timeout_auto", "full_auto"} and self._on_proposal_persisted:
            self._on_proposal_persisted(proposal_id)
        return {**body, "status": "pending", "reviewPolicy": review_policy, "autoReviewStatus": auto_status}

    @staticmethod
    def _thread(snapshot: dict, thread_id: str) -> dict:
        for thread in snapshot["threads"]:
            if thread["id"] == thread_id:
                return thread
        raise LookupError(thread_id)

    @staticmethod
    def _validate_thread(thread: dict, namespace: str, deployment: str) -> None:
        if (thread["namespace"], thread["target"]) != (namespace, deployment):
            raise ValueError("The proposal thread has a different target")
        if thread["status"] not in {"resolved", "pending_approval"} or thread.get("pendingApproval"):
            raise ValueError("The thread is not available for a new approval")

    async def approve(self, thread_id: str, proposal_id: str, actor: str, *,
                      review_role: str = "人工审批", role_type: str = "human",
                      thinking: str | None = None, instruction: str | None = None,
                      expected_auto_status: str | None = None) -> dict:
        return await self._decide(
            thread_id, proposal_id, actor, "approved", instruction=instruction,
            review_role=review_role, role_type=role_type, thinking=thinking,
            expected_auto_status=expected_auto_status,
        )

    async def hold_auto_review(self, thread_id: str, proposal_id: str, actor: str) -> dict:
        """Lock a pending proposal so automated model review will not approve it."""
        async with self.store.change() as change:
            record = change.state.setdefault("proposals", {}).get(proposal_id)
            if record is None or record.get("threadId") != thread_id:
                raise LookupError(proposal_id)
            if record.get("status") != "pending" or not verify_proposal(record, policy=self._policy):
                raise ValueError("The proposal is no longer valid")
            thread = next((item for item in change.snapshot["threads"] if item["id"] == thread_id), None)
            if not thread or (thread.get("pendingApproval") or {}).get("id") != proposal_id:
                raise ValueError("The proposal is no longer the current approval")
            if record.get("autoReviewStatus") == "locked_manual":
                return {"accepted": True, "requestId": proposal_id, "autoReviewStatus": "locked_manual"}
            reason = f"操作员 {actor} 已锁定为手动审批。"
            record["autoReviewStatus"] = "locked_manual"
            record["autoReviewAt"] = None
            record["autoReviewReason"] = reason
            updated_approval = {
                **(thread.get("pendingApproval") or {}),
                "autoReviewStatus": "locked_manual",
                "autoReviewReason": reason,
            }
            updated_approval.pop("autoReviewAt", None)
            updated_thread = {**thread, "pendingApproval": updated_approval}
            change.snapshot["threads"] = [
                updated_thread if item["id"] == thread_id else item for item in change.snapshot["threads"]
            ]
            change.emit("thread.updated", updated_thread, thread_id)
            _sync_timeline_approval(change, thread_id, updated_approval)
            _audit(change, record, actor, "locked_manual", f"操作员接管并锁定自动审批：{proposal_id}")
        return {"accepted": True, "requestId": proposal_id, "autoReviewStatus": "locked_manual"}

    async def reject(self, thread_id: str, proposal_id: str, actor: str, instruction: str) -> dict:
        instruction = instruction.strip()
        if not instruction or len(instruction) > 2000:
            raise ValueError("A bounded replanning instruction is required")
        from app.router_intent import RouterMessageRejected, plan_action_preview

        preview_plan = None
        snapshot = await self.store.snapshot()
        try:
            preview_plan = plan_action_preview(
                instruction, snapshot, self._policy.namespace, actor=actor, context_thread_id=thread_id,
                require_preview_keyword=False, allow_pending_thread=True, policy=self._policy,
            )
        except RouterMessageRejected:
            preview_plan = None

        can_repropose = bool(
            preview_plan is not None
            and preview_plan.thread_id == thread_id
            and (preview_plan.kind == "scale" or self.remediation is not None)
        )
        response, applied = await self._commit_decision(
            thread_id, proposal_id, actor, "rejected", instruction, enqueue_followup=not can_repropose,
        )
        if not applied or not can_repropose or preview_plan is None:
            return response

        try:
            if preview_plan.kind == "scale":
                assert preview_plan.replicas is not None
                kwargs = {"deployment": preview_plan.deployment} if preview_plan.deployment else {}
                await self.propose_scale(thread_id, preview_plan.replicas, actor, **kwargs)
            else:
                kwargs = {"memory_mib": preview_plan.memory_mib}
                if preview_plan.deployment:
                    kwargs["deployment"] = preview_plan.deployment
                await self.propose_remediation(thread_id, preview_plan.kind, actor, **kwargs)
        except Exception:
            async with self.store.change() as change:
                thread = self._thread(change.snapshot, thread_id)
                router_message(change, thread_id, "未能按驳回指令直接生成新预览（请确认资源或状态约束），已转为只读补充检查。")
                enqueue(
                    change, target=thread["target"], objective=instruction,
                    alert_name="审批后的补充诊断", parent_id=thread_id, actor=actor,
                    namespace=self._policy.namespace,
                )
        return response

    async def _decide(self, thread_id: str, proposal_id: str, actor: str, decision: str,
                      instruction: str | None = None, *, enqueue_followup: bool = True,
                      review_role: str = "人工审批", role_type: str = "human",
                      thinking: str | None = None, expected_auto_status: str | None = None) -> dict:
        response, _ = await self._commit_decision(
            thread_id, proposal_id, actor, decision, instruction,
            enqueue_followup=enqueue_followup, review_role=review_role,
            role_type=role_type, thinking=thinking, expected_auto_status=expected_auto_status,
        )
        return response

    async def _commit_decision(self, thread_id: str, proposal_id: str, actor: str, decision: str,
                               instruction: str | None = None, *, enqueue_followup: bool = True,
                               review_role: str = "人工审批", role_type: str = "human",
                               thinking: str | None = None,
                               expected_auto_status: str | None = None) -> tuple[dict, bool]:
        response = {"accepted": True, "requestId": proposal_id}
        async with self.store.change() as change:
            record = change.state.setdefault("proposals", {}).get(proposal_id)
            if record is None or record.get("threadId") != thread_id:
                raise LookupError(proposal_id)
            if (record.get("decision") == decision and record.get("reviewer") == actor
                    and record.get("instruction") == instruction and verify_proposal(record, policy=self._policy)):
                return response, False
            if record.get("status") != "pending" or not verify_proposal(record, policy=self._policy):
                raise ValueError("The proposal is no longer valid")
            if expected_auto_status is not None and record.get("autoReviewStatus") != expected_auto_status:
                raise ValueError("Proposal auto-review state changed before decision could commit")
            thread = next((item for item in change.snapshot["threads"] if item["id"] == thread_id), None)
            if not thread or (thread.get("pendingApproval") or {}).get("id") != proposal_id:
                raise ValueError("The proposal is no longer the current approval")
            scope = record.get("action", record)
            if (thread["namespace"], thread["target"]) != (scope["namespace"], scope["deployment"]):
                raise ValueError("The proposal thread has a different target")
            expired = datetime.now(UTC) >= datetime.fromisoformat(record["expiresAt"])
            if expired:
                _expire_pending(change, record)
            else:
                record.update(status=decision, decision=decision, reviewer=actor, decisionAt=timestamp(),
                              instruction=instruction)
                if decision == "approved":
                    record["autoReviewStatus"] = (
                        "auto_approved" if role_type != "human" else "manual_approved"
                    )
                    record["autoReviewAt"] = None
                    change.state.setdefault("action_jobs", {})[proposal_id] = {
                        "proposalId": proposal_id, "threadId": thread_id, "status": "queued",
                        "attempts": 0, "availableAt": 0, "leaseUntil": 0, "generation": None,
                    }
                default_thinking = (
                    "已批准，等待隔离执行器处理。" if decision == "approved"
                    else ("已驳回，准备重新生成变更提案。" if not enqueue_followup else "已驳回，安排补充诊断。")
                )
                review_step = {
                    "id": "review-" + proposal_id, "role": review_role, "roleType": role_type,
                    "timestamp": record["decisionAt"], "latencyMs": 0, "tokens": 0,
                    "thinking": thinking or default_thinking,
                }
                _settle_thread(change, thread_id, proposal_id, "running" if decision == "approved" else "resolved",
                               step=review_step, task_state="verifying" if decision == "approved" else None)
                audit_detail = f"{proposal_id}: {instruction}" if instruction else proposal_id
                _audit(change, record, actor, decision, audit_detail)
                _update_timeline(change, thread_id, proposal_id, decision, instruction)
                if decision == "rejected" and enqueue_followup:
                    enqueue(change, target=scope["deployment"], objective=instruction,
                            alert_name="审批后的补充诊断", parent_id=thread_id, actor=actor,
                            namespace=self._policy.namespace)
        if expired:
            raise ValueError("The proposal has expired")
        return response, True


def _audit(change: Change, record: dict, actor: str, decision: str, detail: str) -> None:
    thread_id = record["threadId"]
    action = record.get("action")
    tool = _REMEDIATION_DISPLAY[action["kind"]][0] if action else "k8s_scale_deployment"
    scope = action or record
    append_audit(
        change, actor=actor, thread_id=thread_id, tool=tool,
        target=f"{scope['namespace']}/{scope['deployment']}", risk="HIGH_RISK",
        decision=decision, detail=detail[:500], emit_thread=thread_id,
    )


def _expire_pending(change: Change, record: dict) -> None:
    record.update(status="expired", decisionAt=timestamp())
    thread_id, proposal_id = record["threadId"], record["id"]
    _settle_thread(change, thread_id, proposal_id, "resolved")
    _audit(change, record, "podpond-action-executor", "expired", proposal_id)
    _update_timeline(change, thread_id, proposal_id, "rejected", "提案已过期，请重新生成。")


def _settle_thread(change: Change, thread_id: str, proposal_id: str, status: str, report: str | None = None,
                   *, step: dict | None = None, task_state: str | None = None, outcome: str | None = None) -> None:
    for index, thread in enumerate(change.snapshot["threads"]):
        if thread["id"] != thread_id:
            continue
        active = thread.get("pendingApproval")
        if active and active.get("id") != proposal_id:
            return
        updated = {**thread, "status": status, "pendingApproval": None, "taskState": task_state, "outcome": outcome}
        if report:
            updated["postMortem"] = (thread.get("postMortem") or "") + "\n\n" + report
        if step:
            updated["steps"] = [*thread["steps"], step]
            updated["durationMs"] += step["latencyMs"]
        change.snapshot["threads"][index] = updated
        change.emit("thread.updated", updated, thread_id)
        return


def _update_timeline(change: Change, thread_id: str, proposal_id: str, status: str, instruction: str | None) -> None:
    items = change.snapshot.get("routerTimeline", [])
    for index, item in enumerate(items):
        if item.get("id") == "approval:" + proposal_id:
            updated = {**item, "status": status, "instruction": instruction}
            items[index] = updated
            change.emit("router.item", updated, thread_id)
            return


@dataclass(frozen=True)
class ActionLease:
    proposal: Proposal
    generation: str
    attempts: int


class ScaleActionExecutor:
    """Runs approved compare-and-set jobs using the isolated Kubernetes identity."""

    def __init__(self, store: Store, adapter: ScaleExecutorAdapter,
                 remediation: RemediationExecutorAdapter | None = None,
                 *, policy: ClusterPolicy | None = None,
                 webhook_notifier: Any = None):
        self.store = store
        self.adapter = adapter
        self.remediation = remediation
        self._policy = policy or load_policy()
        self._webhook_notifier = webhook_notifier

    async def claim(self) -> ActionLease | None:
        async with self.store.change() as change:
            now = datetime.now(UTC).timestamp()
            jobs = change.state.setdefault("action_jobs", {})
            proposals = change.state.setdefault("proposals", {})
            for proposal_id, job in jobs.items():
                if job["status"] not in {"queued", "running"}:
                    continue
                if job["status"] == "running" and job["leaseUntil"] > now:
                    continue
                proposal_doc = proposals.get(proposal_id)
                if not proposal_doc or proposal_doc.get("status") != "approved" or not verify_proposal(proposal_doc, policy=self._policy):
                    job["status"] = "rejected"
                    change.touch()
                    continue
                if job.get("availableAt", 0) > now:
                    continue
                proposal = (_remediation_from_document(proposal_doc, policy=self._policy) if "action" in proposal_doc
                            else _from_document(proposal_doc))
                if job["attempts"] >= 8:
                    self._record_result(
                        change, proposal, job, proposal_doc, "failed",
                        "action executor attempt limit exceeded",
                    )
                    continue
                generation = uuid4().hex
                job.update(
                    status="running", generation=generation, leaseUntil=now + _LEASE_SECONDS,
                    attempts=job["attempts"] + 1,
                )
                job.setdefault("startedAt", now)
                change.touch()
                return ActionLease(proposal, generation, job["attempts"])
        return None

    async def _settle(self, lease: ActionLease, status: str, detail: str) -> bool:
        async with self.store.change() as change:
            job = change.state.setdefault("action_jobs", {}).get(lease.proposal.id)
            proposal = change.state.setdefault("proposals", {}).get(lease.proposal.id)
            if not job or job.get("status") != "running" or job.get("generation") != lease.generation or not proposal:
                return False
            self._record_result(change, lease.proposal, job, proposal, status, detail)
        if self._webhook_notifier is not None:
            action = lease.proposal
            if isinstance(action, RemediationProposal):
                title = _remediation_display(action.action.kind, action.action.deployment)[2]
                target = f"{action.action.namespace}/{action.action.deployment}"
            else:
                title, target = "扩容执行", f"{action.namespace}/{action.deployment}"
            outcome = "健康复查通过" if status == "completed" else f"执行状态：{status}"
            self._webhook_notifier.notify(
                "execution_completed",
                f"{title}（{outcome}）",
                detail[:240] or outcome,
                target=target,
                thread_id=action.thread_id,
                proposal_id=action.id,
            )
        return True

    @staticmethod
    def _record_result(change: Change, action: Proposal, job: dict, proposal: dict,
                       status: str, detail: str) -> None:
        job.update(status=status, leaseUntil=0)
        proposal.update(status=status, executionDetail=detail[:500], finishedAt=timestamp())
        completed = status == "completed"
        outcome = "健康复查通过" if completed else "未完成或未通过健康复查"
        if isinstance(action, RemediationProposal):
            title = _remediation_display(action.action.kind, action.action.deployment)[2]
            target = f"{action.action.namespace}/{action.action.deployment}"
        else:
            title, target = "扩容执行", f"{action.namespace}/{action.deployment}"
        report = f"### {title}\n\n- 目标：{target}\n- 结果：{outcome}\n- 提案：{action.id}"
        started = job.get("startedAt")
        elapsed = max(0, round((datetime.now(UTC).timestamp() - started) * 1000)) if started is not None else 0
        verification_step = {
            "id": "verification-" + action.id, "role": "隔离执行器", "roleType": "verify",
            "timestamp": proposal["finishedAt"], "latencyMs": elapsed, "tokens": 0, "thinking": outcome,
            "toolCall": {"name": "verify_cluster_health", "args": {"proposalId": action.id, "target": target},
                         "output": {"status": status, "ready": completed, "attempts": job["attempts"], "detail": detail[:500]}},
        }
        _settle_thread(change, action.thread_id, action.id, "resolved", report, step=verification_step,
                       outcome="health_verified" if completed else "verification_failed")
        _audit(change, proposal, "podpond-action-executor", status, detail)
        _update_timeline(change, action.thread_id, action.id, "approved" if completed else "rejected",
                         None if completed else "变更未完成：" + detail[:160])

    async def retry(self, lease: ActionLease, reason: str) -> bool:
        async with self.store.change() as change:
            job = change.state.setdefault("action_jobs", {}).get(lease.proposal.id)
            proposal = change.state.setdefault("proposals", {}).get(lease.proposal.id)
            if not job or job.get("status") != "running" or job.get("generation") != lease.generation or not proposal:
                return False
            if job["attempts"] >= 8:
                self._record_result(change, lease.proposal, job, proposal, "failed", reason)
                return True
            delay = min(2 ** min(job["attempts"] - 1, 7), 120)
            job.update(status="queued", leaseUntil=0, availableAt=datetime.now(UTC).timestamp() + delay)
            job["lastError"] = reason[:120]
            change.touch()
        return True

    async def run_one(self) -> bool:
        lease = await self.claim()
        if lease is None:
            return False
        proposal = lease.proposal
        if not verify_proposal(proposal.document(), policy=self._policy):
            await self._settle(lease, "rejected", "proposal integrity check failed")
            return True
        if isinstance(proposal, RemediationProposal):
            await self._run_remediation(lease, proposal)
            return True
        try:
            current = await self.adapter.get_scale_target(proposal.namespace, proposal.deployment)
        except Exception as exc:
            await self.retry(lease, type(exc).__name__)
            return True
        if current.namespace != proposal.namespace or current.name != proposal.deployment or current.uid != proposal.target_uid:
            await self._settle(lease, "stale", "target identity changed")
            return True
        if current.replicas == proposal.desired_replicas:
            await self._verify(lease, 0, "target already satisfies the approved desired state")
            return True
        if datetime.now(UTC) >= datetime.fromisoformat(proposal.expires_at):
            await self._settle(lease, "expired", "approval expired before apply")
            return True
        if current.resource_version != proposal.resource_version or current.replicas != proposal.current_replicas:
            await self._settle(lease, "stale", "resourceVersion or replica count changed")
            return True
        try:
            await self.adapter.dry_run_scale(proposal)
            if datetime.now(UTC) >= datetime.fromisoformat(proposal.expires_at):
                await self._settle(lease, "expired", "approval expired during dry run")
                return True
            await self.adapter.apply_scale(proposal)
        except Exception as exc:
            # Reconcile before retry. An apply may have succeeded before a response timeout.
            try:
                after = await self.adapter.get_scale_target(proposal.namespace, proposal.deployment)
            except Exception:
                await self.retry(lease, type(exc).__name__)
                return True
            if after.uid == proposal.target_uid and after.replicas == proposal.desired_replicas:
                await self._verify(lease, 0, "approved desired state observed after uncertain apply")
                return True
            if after.uid != proposal.target_uid or after.resource_version != proposal.resource_version:
                await self._settle(lease, "stale", "target changed during apply")
            elif isinstance(exc, ValueError) or (
                isinstance(exc, ApiException) and exc.status not in {0, 429, 500, 502, 503, 504}
            ):
                await self._settle(lease, "failed", type(exc).__name__)
            else:
                await self.retry(lease, type(exc).__name__)
            return True
        await self._verify(lease, 60, "approved scale passed the readiness check")
        return True

    async def _run_remediation(self, lease: ActionLease, proposal: RemediationProposal) -> None:
        adapter = self.remediation
        if adapter is None:
            await self._settle(lease, "failed", "remediation executor is disabled")
            return
        action, expires = proposal.action, datetime.fromisoformat(proposal.expires_at)
        try:
            state = await adapter.reconcile(action)
        except Exception as exc:
            await self.retry(lease, type(exc).__name__)
            return
        if state == "desired":
            await self._verify(lease, 0, "target already satisfies the approved desired state")
            return
        if state == "stale":
            await self._settle(lease, "stale", "target identity, resourceVersion, or current value changed")
            return
        if datetime.now(UTC) >= expires:
            await self._settle(lease, "expired", "approval expired before apply")
            return
        try:
            result = await adapter.apply(action, expires_at=expires)
        except RemediationPolicyViolation as exc:
            await self._settle(lease, "failed", str(exc))
            return
        except Exception as exc:
            try:
                state = await adapter.reconcile(action)
            except Exception:
                await self.retry(lease, type(exc).__name__)
                return
            if state == "desired":
                await self._verify(lease, 0, "approved desired state observed after uncertain apply")
            elif state == "stale":
                await self._settle(lease, "stale", "target changed during apply")
            elif datetime.now(UTC) >= expires:
                await self._settle(lease, "expired", "approval expired during dry run")
            elif isinstance(exc, ValueError) or (
                isinstance(exc, ApiException) and exc.status not in {0, 429, 500, 502, 503, 504}
            ):
                await self._settle(lease, "failed", type(exc).__name__)
            else:
                await self.retry(lease, type(exc).__name__)
            return
        if result == "already_desired":
            await self._verify(lease, 0, "target already satisfies the approved desired state")
        else:
            await self._verify(lease, 60, "approved remediation passed the readiness check")

    async def _verify(self, lease: ActionLease, timeout_seconds: float, detail: str) -> None:
        try:
            if isinstance(lease.proposal, RemediationProposal):
                ready = await self.remediation.wait_ready(lease.proposal.action, timeout_seconds)
            else:
                ready = await self.adapter.wait_ready(lease.proposal, timeout_seconds)
        except Exception as exc:
            await self.retry(lease, "readiness check: " + type(exc).__name__)
            return
        if ready:
            await self._settle(lease, "completed", detail)
        else:
            await self.retry(lease, "readiness check is still pending")

    async def expire_pending(self) -> None:
        async with self.store.change() as change:
            now = datetime.now(UTC)
            for proposal in change.state.get("proposals", {}).values():
                if (proposal.get("status") == "pending" and verify_proposal(proposal, policy=self._policy)
                        and now >= datetime.fromisoformat(proposal["expiresAt"])):
                    _expire_pending(change, proposal)
