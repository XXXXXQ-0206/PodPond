"""Namespaced, read-only Kubernetes and Prometheus observations."""

from __future__ import annotations

import asyncio
import json
import math
import re
import ssl
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4

import httpx
import yaml
from kubernetes import client, config
from kubernetes.client.exceptions import ApiException
from kubernetes.utils.quantity import parse_quantity

from app.config import Settings
from app.observations import OBSERVATION_TOOLS, ObservationKind
from app.relay import clean_text

NAMESPACE = "demo-app"
REQUEST_TIMEOUT = (3, 8)
LIST_PAGE_SIZE = 250
MAX_LIST_PAGES = 8
MAX_LOG_BYTES = 64 * 1024
MAX_LOG_LINES = 256
MAX_LINE_CHARS = 2048
MAX_METRIC_PODS = 32
MAX_TOOL_TARGETS = 200
MAX_ROLLOUT_REVISIONS = 12
MAX_SERVICE_ENDPOINTS = 24
MAX_TOOL_FIELDS = 8
METRIC_POINTS = 21
METRIC_STEP_SECONDS = 30
METRIC_RESPONSE_BYTES = 128 * 1024
RESOURCE_NAME = re.compile(
    r"[a-z0-9](?:[-a-z0-9]*[a-z0-9])?(?:\.[a-z0-9](?:[-a-z0-9]*[a-z0-9])?)*"
)
_LOG_TS_RE = re.compile(r"^\d{4}-\d{2}-\d{2}T")
_LOG_LEVEL_RE = re.compile(r"\b(FATAL|ERROR|WARN(?:ING)?)\b", flags=re.I)


class ResourceNotFound(ValueError):
    """The target is outside the current namespaced inventory."""


class ClusterUnavailable(RuntimeError):
    """The observation could not be safely completed."""


@dataclass(frozen=True)
class ClusterSnapshot:
    pods: list[dict]
    events: list[dict]


@dataclass(frozen=True)
class Observation:
    output: dict
    resource_refs: list[str]
    spill: dict | None = None
    metrics_profile: dict | None = None


def _valid_resource_name(name: str) -> bool:
    return len(name) <= 253 and RESOURCE_NAME.fullmatch(name) is not None


def _checked_url(value: str, *, https_only: bool = False) -> str:
    parsed = urlsplit(value)
    schemes = ("https",) if https_only else ("https", "http")
    if (
        parsed.scheme not in schemes
        or not parsed.hostname
        or parsed.username is not None
        or parsed.password is not None
        or parsed.query
        or parsed.fragment
        or "\\" in value
    ):
        raise ValueError("Invalid configured cluster service URL")
    return value.rstrip("/")


def _static_kubeconfig(path: str, context: str | None) -> dict:
    # Explicit local developer credentials may use tokens or certificates.
    # An exec or auth-provider entry turns client initialization into code execution.
    source = Path(path).resolve(strict=True)
    with source.open(encoding="utf-8") as file:
        document = yaml.safe_load(file)
    if not isinstance(document, dict):
        raise ValueError("Invalid kubeconfig")

    active_context = context or document.get("current-context")
    if not isinstance(active_context, str) or not active_context:
        raise ValueError("Select a kubeconfig context")

    def select(section: str, name: str, field: str) -> dict:
        values = [item[field] for item in document.get(section, []) if item["name"] == name]
        if len(values) != 1 or not isinstance(values[0], dict):
            raise ValueError(f"Invalid kubeconfig {field} selection")
        return {**values[0]}

    selected = select("contexts", active_context, "context")
    identity = select("users", selected.get("user", ""), "user")
    cluster = select("clusters", selected.get("cluster", ""), "cluster")
    if {"exec", "auth-provider"} & identity.keys():
        raise ValueError("Use a static, read-only kubeconfig credential")
    if cluster.get("insecure-skip-tls-verify") or cluster.get("proxy-url"):
        raise ValueError("Kubeconfig must use verified, direct TLS")
    _checked_url(cluster["server"], https_only=True)
    for fields, keys in (
        (identity, ("tokenFile", "client-certificate", "client-key")),
        (cluster, ("certificate-authority",)),
    ):
        for key in keys:
            if fields.get(key):
                fields[key] = str(source.parent / fields[key])

    return {
        "apiVersion": "v1",
        "kind": "Config",
        "current-context": active_context,
        "contexts": [{"name": active_context, "context": selected}],
        "clusters": [{"name": selected["cluster"], "cluster": cluster}],
        "users": [{"name": selected["user"], "user": identity}],
    }


def _namespaced_list(method: Callable, *, namespace: str = NAMESPACE, **filters) -> list:
    items = []
    cursor = None
    for _ in range(MAX_LIST_PAGES):
        page = method(
            namespace, limit=LIST_PAGE_SIZE, _continue=cursor, _request_timeout=REQUEST_TIMEOUT, **filters,
        )
        items.extend(
            item for item in page.items if item.metadata.namespace == namespace
        )
        cursor = page.metadata._continue
        if not cursor:
            return items
    raise ClusterUnavailable("Namespaced inventory exceeds the supported page limit")


def _controller(resource, *, kind: str | None = None):
    return next(
        (owner for owner in resource.metadata.owner_references or ()
         if owner.controller is True and (kind is None or owner.kind == kind)),
        None,
    )


def _age(created_at: datetime | None, now: datetime) -> str:
    if not created_at:
        return "—"
    seconds = max(0, int((now - created_at).total_seconds()))
    for label, period in (("d", 86400), ("h", 3600), ("m", 60)):
        if seconds >= period:
            return f"{seconds // period}{label}"
    return f"{seconds}s"


def _pod_status(pod, deployments: dict[str, str], now: datetime, namespace: str = NAMESPACE) -> dict:
    owner = _controller(pod)
    replica_set = owner.name if owner and owner.kind == "ReplicaSet" else None
    workload = deployments.get(replica_set, replica_set) if replica_set else owner.name if owner else pod.metadata.name
    containers = pod.status.container_statuses or ()
    expected = pod.spec.containers or ()
    ready = sum(status.ready is True for status in containers)
    phase = pod.status.reason or pod.status.phase or "Unknown"
    if pod.metadata.deletion_timestamp:
        phase = "Terminating"
    else:
        for status in containers:
            state = status.state
            detail = (state.waiting or state.terminated) if state else None
            if detail and detail.reason:
                phase = detail.reason
                break
    projected = {
        "name": pod.metadata.name,
        "deployment": workload,
        "namespace": namespace,
        "ready": f"{ready}/{len(expected)}",
        "status": phase,
        "restarts": sum(status.restart_count or 0 for status in containers),
        "age": _age(pod.metadata.creation_timestamp, now),
        "image": ", ".join(container.image for container in expected if container.image),
        "cpu": "—",
        "memory": "—",
        "node": pod.spec.node_name or "—",
    }
    if replica_set:
        projected["replicaSet"] = replica_set
    return projected


def _enrich_pod_diagnostics(projected: dict, pod) -> dict:
    """Attach bounded container resource limits and termination evidence for read-only readiness diagnostics."""
    enriched = dict(projected)
    statuses = getattr(getattr(pod, "status", None), "container_statuses", None) or ()
    for status in statuses:
        state = getattr(status, "state", None)
        terminated = getattr(state, "terminated", None) if state else None
        if terminated and getattr(terminated, "exit_code", None) is not None and "exitCode" not in enriched:
            enriched["exitCode"] = int(terminated.exit_code)
        last_state = getattr(status, "last_state", None)
        last_terminated = getattr(last_state, "terminated", None) if last_state else None
        if last_terminated:
            if getattr(last_terminated, "reason", None) and "lastTerminatedReason" not in enriched:
                enriched["lastTerminatedReason"] = str(last_terminated.reason)[:120]
            if getattr(last_terminated, "exit_code", None) is not None and "lastExitCode" not in enriched:
                enriched["lastExitCode"] = int(last_terminated.exit_code)

    containers = getattr(getattr(pod, "spec", None), "containers", None) or ()
    limits: list[str] = []
    requests: list[str] = []
    for container in containers[:MAX_TOOL_FIELDS]:
        res = getattr(container, "resources", None)
        lim = getattr(res, "limits", None) if res else None
        req = getattr(res, "requests", None) if res else None
        if isinstance(lim, dict) and lim.get("memory"):
            limits.append(str(lim["memory"])[:32])
        if isinstance(req, dict) and req.get("memory"):
            requests.append(str(req["memory"])[:32])
    if limits:
        enriched["memoryLimit"] = ", ".join(limits)[:64]
    if requests:
        enriched["memoryRequest"] = ", ".join(requests)[:64]
    return enriched


def _event_status(event) -> dict:
    involved = event.involved_object
    kind = (involved.kind or "object").lower()
    observed_at = (
        event.series.last_observed_time if event.series else None
    ) or event.event_time or event.last_timestamp or event.metadata.creation_timestamp
    return {
        "id": event.metadata.uid or event.metadata.name,
        "time": observed_at.isoformat() if observed_at else "",
        "type": "Warning" if event.type == "Warning" else "Normal",
        "reason": (event.reason or "")[:160],
        "object": f"{kind}/{involved.name or ''}",
        "message": (event.message or "")[:MAX_LINE_CHARS],
    }


def _log_lines(raw: bytes) -> list[dict]:
    lines = []
    for number, line in enumerate(
        raw.decode("utf-8", errors="replace").splitlines()[-MAX_LOG_LINES:], start=1,
    ):
        timestamp, separator, message = line.partition(" ")
        if not separator or not _LOG_TS_RE.match(timestamp):
            timestamp, message = "", line
        severity = _LOG_LEVEL_RE.search(message)
        if severity:
            matched = severity.group(0).upper()
            level = "WARN" if matched == "WARNING" else matched
        else:
            level = "INFO"
        lines.append({
            "number": number,
            "timestamp": timestamp[:40],
            "level": level,
            "text": clean_text(message, MAX_LINE_CHARS),
            "highlight": level in {"ERROR", "FATAL"},
        })
    return lines


def _memory_limit(pods: list) -> int:
    limits = [
        (container.resources.limits or {}).get("memory") if container.resources else None
        for pod in pods for container in pod.spec.containers or ()
    ]
    if not limits or not all(limits):
        return 0
    try:
        return round(sum(parse_quantity(limit) for limit in limits) / (1024 * 1024))
    except (ValueError, ArithmeticError):
        return 0


def _rollout_containers(template) -> list[dict]:
    return [
        {"name": item.name, "image": (item.image or "")[:500]}
        for item in (template.spec.containers or ())[:MAX_TOOL_FIELDS]
    ]


def _revision(replica_set) -> int | None:
    value = (replica_set.metadata.annotations or {}).get("deployment.kubernetes.io/revision", "")
    return int(value) if re.fullmatch(r"[0-9]{1,18}", value) else None


def _endpoint_view(endpoint, address_type: str, namespace: str = NAMESPACE) -> dict:
    conditions = endpoint.conditions
    target = endpoint.target_ref
    row = {
        "addressType": address_type,
        "addresses": [address[:253] for address in (endpoint.addresses or ())[:4]],
        "ready": conditions.ready if conditions else None,
        "serving": conditions.serving if conditions else None,
        "terminating": conditions.terminating if conditions else None,
    }
    if (target and target.kind == "Pod" and target.namespace == namespace
            and target.name and _valid_resource_name(target.name)):
        row["podName"] = target.name
    return row


class ClusterReader:
    def __init__(
        self,
        core: client.CoreV1Api,
        apps: client.AppsV1Api,
        api_client: client.ApiClient,
        prometheus_url: str | None = None,
        prometheus_client: httpx.AsyncClient | None = None,
        *,
        prometheus_verify: ssl.SSLContext | bool = True,
        discovery: client.DiscoveryV1Api | None = None,
        namespace: str = NAMESPACE,
    ) -> None:
        self._core = core
        self._apps = apps
        self._discovery = discovery if discovery is not None else client.DiscoveryV1Api(api_client)
        self._api_client = api_client
        self._namespace = namespace
        self._prometheus_url = _checked_url(prometheus_url) if prometheus_url else None
        self._prometheus = prometheus_client
        self._owns_prometheus = prometheus_url is not None and prometheus_client is None
        if self._owns_prometheus:
            self._prometheus = httpx.AsyncClient(
                timeout=8, follow_redirects=False, trust_env=False, verify=prometheus_verify,
            )

    def _inventory(self) -> list[tuple[dict, object]]:
        pods = _namespaced_list(self._core.list_namespaced_pod, namespace=self._namespace)
        replica_sets = _namespaced_list(self._apps.list_namespaced_replica_set, namespace=self._namespace)
        deployments = {
            group.metadata.name: owner.name
            for group in replica_sets
            if (owner := _controller(group, kind="Deployment"))
        }
        now = datetime.now(UTC)
        return [
            (_pod_status(pod, deployments, now, self._namespace), pod)
            for pod in sorted(pods, key=lambda item: item.metadata.name)
        ]

    def _events(self) -> list[dict]:
        events = [
            _event_status(event)
            for event in _namespaced_list(self._core.list_namespaced_event, namespace=self._namespace)
            if not event.involved_object.namespace or event.involved_object.namespace == self._namespace
        ]
        return sorted(events, key=lambda event: (event["time"], event["id"]), reverse=True)

    def _snapshot(self) -> ClusterSnapshot:
        return ClusterSnapshot([status for status, _ in self._inventory()], self._events()[:100])

    async def snapshot(self) -> ClusterSnapshot:
        return await asyncio.to_thread(self._snapshot)

    def _target_pods(self, target: str) -> list[tuple[dict, object]]:
        inventory = self._inventory()
        if target == self._namespace:
            return inventory
        matches = [
            (status, pod) for status, pod in inventory
            if target in (status["name"], status["deployment"], status.get("replicaSet"))
        ]
        if matches:
            return matches
        self._deployment(target)
        return []

    def _deployment(self, target: str):
        try:
            workload = self._apps.read_namespaced_deployment(
                target, self._namespace, _request_timeout=REQUEST_TIMEOUT,
            )
        except ApiException as error:
            if error.status == 404:
                raise ResourceNotFound(f"Target is absent from the {self._namespace} inventory") from None
            raise
        if workload.metadata.namespace != self._namespace or workload.metadata.name != target:
            raise ResourceNotFound(f"Target is absent from the {self._namespace} inventory")
        return workload

    def _tool_targets(self) -> list[str]:
        deployments = _namespaced_list(self._apps.list_namespaced_deployment, namespace=self._namespace)
        return sorted({
            item.metadata.name for item in deployments
            if item.metadata.name and _valid_resource_name(item.metadata.name)
        })[:MAX_TOOL_TARGETS]

    async def tool_targets(self) -> list[str]:
        try:
            return await asyncio.to_thread(self._tool_targets)
        except ApiException:
            raise ClusterUnavailable("Kubernetes Deployment inventory unavailable") from None

    def _rollout(self, target: str) -> Observation:
        workload = self._deployment(target)
        replica_sets = [
            group for group in _namespaced_list(self._apps.list_namespaced_replica_set, namespace=self._namespace)
            if (controller := _controller(group, kind="Deployment"))
            and workload.metadata.uid and controller.uid == workload.metadata.uid and controller.name == target
        ]
        replica_sets.sort(key=lambda group: (_revision(group) or 0, group.metadata.name), reverse=True)
        group_uids = {group.metadata.uid for group in replica_sets if group.metadata.uid}
        refs = sorted(
            pod.metadata.name for pod in _namespaced_list(self._core.list_namespaced_pod, namespace=self._namespace)
            if (controller := _controller(pod, kind="ReplicaSet")) and controller.uid in group_uids
        )[:100]
        status = workload.status
        return Observation({
            "deployment": {
                "name": target,
                "namespace": self._namespace,
                "generation": workload.metadata.generation,
                "observedGeneration": status.observed_generation if status else None,
                "desiredReplicas": workload.spec.replicas if workload.spec.replicas is not None else 1,
                "updatedReplicas": (status.updated_replicas or 0) if status else 0,
                "readyReplicas": (status.ready_replicas or 0) if status else 0,
                "availableReplicas": (status.available_replicas or 0) if status else 0,
                "conditions": [
                    {"type": item.type[:80], "status": item.status, "reason": (item.reason or "")[:120]}
                    for item in ((status.conditions or ()) if status else ())[:MAX_TOOL_FIELDS]
                ],
                "containers": _rollout_containers(workload.spec.template),
            },
            "replicaSets": [
                {
                    "name": group.metadata.name,
                    "revision": _revision(group),
                    "desiredReplicas": group.spec.replicas or 0,
                    "readyReplicas": (group.status.ready_replicas or 0) if group.status else 0,
                    "containers": _rollout_containers(group.spec.template),
                }
                for group in replica_sets[:MAX_ROLLOUT_REVISIONS]
            ],
            "replicaSetsTruncated": len(replica_sets) > MAX_ROLLOUT_REVISIONS,
        }, refs)

    def _endpoints(self, target: str) -> Observation:
        try:
            service = self._core.read_namespaced_service(target, self._namespace, _request_timeout=REQUEST_TIMEOUT)
        except ApiException as error:
            if error.status == 404:
                raise ResourceNotFound(f"Service is absent from the {self._namespace} inventory") from None
            raise
        if service.metadata.namespace != self._namespace or service.metadata.name != target:
            raise ResourceNotFound(f"Service is absent from the {self._namespace} inventory")

        label = "kubernetes.io/service-name"
        slices = _namespaced_list(self._discovery.list_namespaced_endpoint_slice,
                                  namespace=self._namespace, label_selector=f"{label}={target}")
        endpoints = []
        ready_count = 0
        endpoint_count = 0
        for group in sorted(slices, key=lambda item: item.metadata.name):
            if (group.metadata.labels or {}).get(label) != target:
                continue
            owner = _controller(group, kind="Service")
            if owner and (owner.uid != service.metadata.uid or owner.name != target):
                continue
            for endpoint in group.endpoints or ():
                endpoint_count += 1
                ready_count += endpoint.conditions is not None and endpoint.conditions.ready is True
                if len(endpoints) < MAX_SERVICE_ENDPOINTS:
                    endpoints.append(_endpoint_view(endpoint, group.address_type, self._namespace))
        return Observation({
            "service": {
                "name": target, "namespace": self._namespace, "type": service.spec.type or "ClusterIP",
                "ports": [
                    {"name": item.name or "", "protocol": item.protocol or "TCP", "port": item.port,
                     "targetPort": item.target_port if item.target_port is not None else item.port}
                    for item in (service.spec.ports or ())[:MAX_TOOL_FIELDS]
                ],
            },
            "endpoints": endpoints,
            "endpointCount": endpoint_count,
            "readyCount": ready_count,
            "endpointsTruncated": endpoint_count > MAX_SERVICE_ENDPOINTS,
        }, sorted({item["podName"] for item in endpoints if "podName" in item}))

    def _log_observation(self, status: dict, pod, *, previous: bool = False) -> Observation:
        if not pod.spec.containers:
            return Observation({"unavailable": "No loggable container"}, [status["name"]])
        container = pod.spec.containers[0].name
        failed = next(
            (item.name for item in pod.status.container_statuses or () if not item.ready),
            None,
        )
        if failed and any(item.name == failed for item in pod.spec.containers):
            container = failed
        try:
            response = self._core.read_namespaced_pod_log(
                status["name"],
                self._namespace,
                container=container,
                timestamps=True,
                previous=previous,
                tail_lines=MAX_LOG_LINES,
                limit_bytes=MAX_LOG_BYTES,
                _request_timeout=REQUEST_TIMEOUT,
                _preload_content=False,
            )
        except ApiException as error:
            if previous and error.status == 400:
                return Observation(
                    {"unavailable": "previous_not_found", "previous": True, "podName": status["name"]},
                    [status["name"]],
                    spill={
                        "refId": f"spill-{uuid4().hex}", "podName": status["name"],
                        "namespace": self._namespace, "totalLines": 0, "compressedTokens": 0,
                        "compressionRatio": "100%", "lines": [],
                    },
                )
            raise
        try:
            # Cap the read independently of the server's limitBytes implementation.
            body = response.read(MAX_LOG_BYTES + 1)
        finally:
            response.close()
            response.release_conn()
        truncated = len(body) > MAX_LOG_BYTES
        logs = _log_lines(body[:MAX_LOG_BYTES])
        return Observation(
            {
                "podName": status["name"], "container": container, "lineCount": len(logs),
                "byteLimitReached": truncated or len(body) == MAX_LOG_BYTES,
                **({"previous": True} if previous else {}),
            },
            [status["name"]],
            spill={
                "refId": f"spill-{uuid4().hex}", "podName": status["name"],
                "namespace": self._namespace, "totalLines": len(logs), "compressedTokens": 0,
                "compressionRatio": "100%", "lines": logs,
            },
        )

    def _pod_logs(self, name: str, *, previous: bool = False) -> Observation:
        try:
            pod = self._core.read_namespaced_pod(name, self._namespace, _request_timeout=REQUEST_TIMEOUT)
        except ApiException as error:
            if error.status == 404:
                raise ResourceNotFound(f"Pod is absent from the {self._namespace} inventory") from None
            raise
        if pod.metadata.namespace != self._namespace or pod.metadata.name != name:
            raise ResourceNotFound(f"Pod is absent from the {self._namespace} inventory")
        return self._log_observation({"name": name}, pod, previous=previous)

    async def pod_logs(self, name: str, *, previous: bool = False) -> Observation:
        if not _valid_resource_name(name):
            raise ValueError("Expected a namespaced Pod name")
        try:
            return await asyncio.to_thread(self._pod_logs, name, previous=previous)
        except ApiException:
            raise ClusterUnavailable("Kubernetes Pod logs unavailable") from None

    def _observe(self, target: str, observation: ObservationKind) -> Observation:
        if observation == "rollout":
            return self._rollout(target)
        if observation == "endpoints":
            return self._endpoints(target)
        selected = self._target_pods(target)
        pods = [status for status, _ in selected]
        refs = [status["name"] for status in pods]
        if observation == "readiness":
            return Observation({"pods": [_enrich_pod_diagnostics(status, pod) for status, pod in selected]}, refs)
        if observation == "events":
            resources = {target, *refs, *(status["deployment"] for status in pods)}
            resources.update(status["replicaSet"] for status in pods if "replicaSet" in status)
            events = [
                event for event in self._events()
                if target == self._namespace or event["object"].split("/", 1)[-1] in resources
            ]
            return Observation({"events": events[:100]}, refs)
        if not selected:
            return Observation({"unavailable": "Target has no running or retained pods"}, refs)
        # Capture a single bounded stream, preferring a non-ready pod for diagnosis.
        status, raw_pod = next(
            ((status, raw) for status, raw in selected
             if status["ready"].split("/")[0] != status["ready"].split("/")[1]),
            selected[0],
        )
        return self._log_observation(status, raw_pod)

    async def observe(self, target: str, observation: str) -> Observation:
        if not _valid_resource_name(target):
            raise ValueError("Expected a namespaced Kubernetes resource name")
        if observation not in OBSERVATION_TOOLS:
            raise ValueError("Unknown read-only observation")
        try:
            if observation == "metrics":
                return await self._metrics(target)
            return await asyncio.to_thread(self._observe, target, observation)
        except ApiException:
            raise ClusterUnavailable("Kubernetes observation failed") from None

    async def _query_range(self, query: str, start: datetime, end: datetime) -> dict[float, float]:
        assert self._prometheus and self._prometheus_url
        data = bytearray()
        async with self._prometheus.stream(
            "GET",
            f"{self._prometheus_url}/api/v1/query_range",
            params={
                "query": query, "start": start.timestamp(), "end": end.timestamp(),
                "step": METRIC_STEP_SECONDS, "timeout": "5s",
            },
        ) as response:
            response.raise_for_status()
            async for chunk in response.aiter_bytes(8192):
                data.extend(chunk)
                if len(data) > METRIC_RESPONSE_BYTES:
                    raise ClusterUnavailable("Prometheus response exceeds the supported size")
        payload = json.loads(data)
        if payload.get("status") != "success" or payload.get("data", {}).get("resultType") != "matrix":
            raise ClusterUnavailable("Prometheus returned an unsuccessful query")
        result = payload["data"]["result"]
        if not result:
            return {}
        if len(result) != 1 or len(result[0]["values"]) > METRIC_POINTS:
            raise ClusterUnavailable("Prometheus returned an unexpected series")
        points = {}
        for timestamp, value in result[0]["values"]:
            timestamp, value = float(timestamp), float(value)
            if start.timestamp() <= timestamp <= end.timestamp() and math.isfinite(value) and value >= 0:
                points[timestamp] = round(value, 2)
        return points

    async def _metrics(self, target: str) -> Observation:
        if not self._prometheus or not self._prometheus_url:
            return Observation({"unavailable": "Prometheus is unconfigured"}, [])
        selected = await asyncio.to_thread(self._target_pods, target)
        refs = [status["name"] for status, _ in selected]
        if not refs:
            return Observation({"unavailable": "Target has no pods"}, refs)
        if len(refs) > MAX_METRIC_PODS or not all(_valid_resource_name(name) for name in refs):
            return Observation({"unavailable": "Target exceeds the bounded Prometheus pod selection"}, refs)
        pod_filter = json.dumps("|".join(name.replace(".", r"\.") for name in refs))
        base_labels = f'namespace="{self._namespace}",pod=~{pod_filter}'
        container_labels = base_labels + ',container!="",container!="POD"'
        queries = {
            "cpuPercent": "100 * sum(rate(container_cpu_usage_seconds_total{" + container_labels + "}[5m]))",
            "memoryMi": "sum(container_memory_working_set_bytes{" + container_labels + "}) / 1048576",
            "errorPercent": (
                "100 * (sum(rate(http_requests_total{" + base_labels + ',code=~"5.."}[5m])) '
                "or 0 * sum(rate(http_requests_total{" + base_labels + "}[5m]))) "
                "/ sum(rate(http_requests_total{" + base_labels + "}[5m]))"
            ),
        }
        end_seconds = int(datetime.now(UTC).timestamp()) // METRIC_STEP_SECONDS * METRIC_STEP_SECONDS
        end = datetime.fromtimestamp(end_seconds, UTC)
        start = end - timedelta(seconds=METRIC_STEP_SECONDS * (METRIC_POINTS - 1))
        try:
            series = dict(zip(queries, await asyncio.gather(*(
                self._query_range(query, start, end) for query in queries.values()
            )), strict=True))
        except (httpx.HTTPError, AttributeError, KeyError, TypeError, ValueError):
            raise ClusterUnavailable("Prometheus observation unavailable") from None
        output = {
            metric: [{"timestamp": int(time * 1000), "value": value} for time, value in sorted(points.items())]
            for metric, points in series.items()
        }
        output["cpuUnit"] = "percent of one core"

        # Align core resource metrics (CPU and memory). When a non-HTTP workload (e.g. Redis)
        # lacks http_requests_total, preserve CPU/memory curves and mark error series unavailable
        # rather than synthesizing zeros or hiding all charts.
        core_dates = sorted(set(series["cpuPercent"]) & set(series["memoryMi"]))
        if not core_dates:
            core_dates = sorted(set(series["cpuPercent"]) | set(series["memoryMi"]))
        has_errors = bool(series["errorPercent"]) and all(time in series["errorPercent"] for time in core_dates)
        profile = None
        if core_dates:
            profile = {
                "cpuSeries": [series["cpuPercent"].get(time, 0) for time in core_dates] if series["cpuPercent"] else [],
                "memorySeries": [series["memoryMi"].get(time, 0) for time in core_dates] if series["memoryMi"] else [],
                "errorSeries": [series["errorPercent"][time] for time in core_dates] if has_errors else [],
                "errorAvailable": has_errors,
                "labels": [datetime.fromtimestamp(time, UTC).strftime("%H:%M:%S UTC") for time in core_dates],
                "timestamps": [int(time * 1000) for time in core_dates],
                "limitMi": _memory_limit([pod for _, pod in selected]),
            }
        return Observation(output, refs, metrics_profile=profile)

    async def close(self) -> None:
        if self._prometheus and self._owns_prometheus:
            await self._prometheus.aclose()
        await asyncio.to_thread(self._api_client.close)


def load_api_client(
    cluster_mode: str,
    kubeconfig_path: str | None = None,
    kubeconfig_context: str | None = None,
) -> client.ApiClient:
    configuration = client.Configuration()
    if cluster_mode == "in_cluster":
        config.load_incluster_config(client_configuration=configuration)
    elif cluster_mode == "kubeconfig":
        if not kubeconfig_path:
            raise ValueError("An explicit read-only kubeconfig path is required")
        document = _static_kubeconfig(kubeconfig_path, kubeconfig_context)
        config.load_kube_config_from_dict(
            document,
            client_configuration=configuration,
            persist_config=False,
        )
    else:
        raise ValueError("Unknown Kubernetes configuration mode")
    configuration.retries = 0
    configuration.proxy = None
    _checked_url(configuration.host, https_only=True)
    return client.ApiClient(configuration)


def create_cluster(settings: Settings) -> ClusterReader | None:
    if settings.cluster_mode == "disabled":
        return None
    policy = settings.active_policy()
    if settings.namespace_allowlist != (policy.namespace,):
        raise ValueError(f"The Kubernetes reader is restricted to {policy.namespace}")
    if settings.prometheus_url:
        _checked_url(settings.prometheus_url)
    api_client = load_api_client(
        settings.cluster_mode,
        settings.kubeconfig_path,
        settings.kubeconfig_context,
    )
    return ClusterReader(
        client.CoreV1Api(api_client), client.AppsV1Api(api_client), api_client, settings.prometheus_url,
        prometheus_verify=settings.upstream_tls_context() if settings.prometheus_url else True,
        namespace=policy.namespace,
    )
