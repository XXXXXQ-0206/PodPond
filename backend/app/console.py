import asyncio
import logging
import re
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from time import monotonic, time
from typing import Literal
from uuid import uuid4

from app.cluster import Observation, ResourceNotFound
from app.observations import OBSERVATION_TOOLS, ObservationKind
from app.policy import ClusterPolicy, load_policy
from app.router_intent import plan_message
from app.store import Change, Store, timestamp

logger = logging.getLogger(__name__)
NAMESPACE = "demo-app"
DNS_NAME = re.compile(r"[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?\Z")
ALERT_WINDOW_SECONDS = 300
ALERT_LIFECYCLE_SECONDS = 86_400
LEASE_SECONDS = 90
MAX_OBSERVATION_ATTEMPTS = 8
AGENT_TEAM = (
    {"id": "norma-worker", "role": "lead", "label": "事务协调"},
    {"id": "diagnostician", "role": "diagnostician", "label": "现象诊断", "parentRole": "lead"},
    {"id": "recovery_reviewer", "role": "recovery_reviewer", "label": "恢复方案复核", "parentRole": "lead"},
)
OBSERVATION_LABELS = {
    "readiness": "就绪状态", "logs": "容器日志", "events": "集群事件",
    "rollout": "发布状态", "endpoints": "服务端点", "metrics": "指标趋势",
}


def agent_team(*, lead_status: str, timestamp_value: str | None = None) -> list[dict]:
    return [{
        **member,
        "status": lead_status if member["role"] == "lead" else "queued",
        **({"startedAt": timestamp_value} if timestamp_value and member["role"] == "lead" else {}),
    } for member in AGENT_TEAM]


def valid_name(name: str) -> bool:
    return bool(DNS_NAME.fullmatch(name))


def uid(prefix: str) -> str:
    return prefix + uuid4().hex


def timeline(change: Change, thread_id: str, content: str, *, worker_id=None, user=False,
             actor: str | None = None, thread_ids: list[str] | None = None,
             thinking_level: str | None = None, model: str | None = None,
             attachments: list[dict] | None = None) -> None:
    item = {
        "id": uid("message-"), "timestamp": timestamp(), "threadId": thread_id,
        **({"kind": "dispatch", "workerId": worker_id, "reused": False}
           if worker_id else {"kind": "message", "role": "user" if user else "router"}),
        "text": content,
        **({"actor": actor} if actor is not None and user else {}),
        **({"threadIds": thread_ids} if thread_ids else {}),
        **({"thinkingLevel": thinking_level} if thinking_level and user else {}),
        **({"model": model} if model and user else {}),
        **({"attachments": attachments} if attachments and user else {}),
    }
    change.snapshot["routerTimeline"] = [*change.snapshot["routerTimeline"][-499:], item]
    change.emit("router.item", item, thread_id)


def upsert_thread(change: Change, thread: dict, *, emit: bool = True) -> None:
    threads = change.snapshot["threads"]
    for index, previous in enumerate(threads):
        if previous["id"] == thread["id"]:
            threads[index] = thread
            break
    else:
        threads.insert(0, thread)
    if emit:
        change.emit("thread.updated", thread, thread["id"])


def lookup_thread(snapshot: dict, thread_id: str) -> dict | None:
    return next((row for row in snapshot["threads"] if row["id"] == thread_id), None)


@dataclass(frozen=True)
class Alert:
    fingerprint: str
    status: Literal["firing", "resolved"]
    name: str
    namespace: str
    target: str
    severity: str
    started_at: float | None = None
    from_pod: bool = False


def _resolve_alert_target(alert: Alert, snapshot: dict, policy: ClusterPolicy) -> str:
    """Resolve Pod-scoped alert targets (e.g. DemoPodOOMKilled) back to their Deployment."""
    if not alert.from_pod or policy.rule_for(alert.target) is not None:
        return alert.target
    for pod in snapshot.get("pods", []):
        if pod.get("namespace") == alert.namespace and pod.get("name") == alert.target:
            deployment = str(pod.get("deployment") or "")
            if valid_name(deployment):
                return deployment
    for name in sorted(policy.workloads, key=len, reverse=True):
        if alert.target.startswith(name + "-") and valid_name(name):
            return name
    return alert.target


def _match_pod_derived_alert(seen: dict, alert: Alert, target: str) -> tuple[str, dict] | None:
    """Merge Pod-level alerts with an active alert targeting the same Deployment within the dedup window."""
    for fingerprint, entry in seen.items():
        if entry.get("resolved"):
            continue
        if (entry.get("namespace") != alert.namespace
                or entry.get("name") != alert.name
                or entry.get("target") != target):
            continue
        if not (entry.get("from_pod") or alert.from_pod):
            continue
        prev_start = entry.get("started_at")
        if alert.started_at is not None and prev_start is not None:
            if abs(alert.started_at - prev_start) > ALERT_WINDOW_SECONDS:
                continue
        return fingerprint, entry
    return None


@dataclass(frozen=True)
class Lease:
    thread_id: str
    generation: str
    worker_id: str
    target: str
    observation: ObservationKind
    attempts: int
    objective: str


_LEASE_SCOPED_JOB_KEYS = (
    "observed",
    "observing",
    "observedByKind",
    "mcpCalls",
    "mcpCalling",
    "spillMeta",
    "metricsProfile",
    "observationStepId",
)


def observation_trace(
    lease: Lease, output: dict | None, elapsed: int, spill: dict | None = None, *, namespace: str = NAMESPACE,
) -> dict:
    observed = output is not None and not output.get("unavailable")
    step = {
        "id": uid("step-"), "role": lease.worker_id, "roleType": "worker",
        "timestamp": timestamp(), "latencyMs": elapsed, "tokens": 0,
        "thinking": observation_summary(lease.observation, output) if observed else "集群观测未取得数据。",
        "toolCall": {"name": OBSERVATION_TOOLS[lease.observation],
                     "args": {"namespace": namespace, "deployment": lease.target},
                     "output": output if output is not None else {"status": "unavailable"}},
    }
    if spill:
        step["inlineSpill"] = spill
    return step


def _is_pod_ready(pod: dict) -> bool:
    count, _, total = str(pod.get("ready", "")).partition("/")
    return count == total and total.isdigit() and int(total) > 0


def append_audit(
    change: Change,
    *,
    actor: str,
    thread_id: str,
    tool: str,
    target: str,
    risk: str,
    decision: str,
    detail: str,
    emit_thread: str | None = None,
) -> dict:
    audit = {
        "id": uid("audit-"),
        "time": timestamp(),
        "actor": actor,
        "thread": thread_id,
        "tool": tool,
        "target": target,
        "risk": risk,
        "decision": decision,
        "detail": detail,
    }
    change.snapshot["auditLogs"] = [audit, *change.snapshot["auditLogs"][:299]]
    change.emit("audit.appended", audit, emit_thread)
    return audit


def observation_summary(kind: ObservationKind, output: dict) -> str:
    if kind == "readiness" and isinstance(pods := output.get("pods"), list):
        ready = sum(_is_pod_ready(pod) for pod in pods)
        return f"发现 {len(pods)} 个实例，其中 {ready} 个就绪。"
    if kind == "events" and isinstance(events := output.get("events"), list):
        warnings = sum(event.get("type") == "Warning" for event in events)
        return f"读取 {len(events)} 条近期事件，其中 {warnings} 条警告。"
    if kind == "logs" and isinstance(lines := output.get("lineCount"), int):
        return f"读取 {lines} 行容器日志。"
    if kind == "rollout" and isinstance(deployment := output.get("deployment"), dict):
        return f"已就绪 {deployment.get('readyReplicas', 0)} 个副本，期望 {deployment.get('desiredReplicas', 0)} 个。"
    if kind == "endpoints" and isinstance(count := output.get("endpointCount"), int):
        return f"发现 {output.get('readyCount', 0)} 个可用端点，共 {count} 个端点。"
    if kind == "metrics" and isinstance(samples := output.get("cpuPercent"), list):
        return f"读取 {len(samples)} 个 CPU 采样点。" if samples else "该时间窗口内暂无 CPU 采样。"
    return f"已完成{OBSERVATION_LABELS[kind]}检查，详情见工具记录。"


def _cascade_note(snapshot: dict, target: str, *, policy: ClusterPolicy | None = None) -> str:
    active = policy or ClusterPolicy.default()
    namespace = active.namespace
    if not active.supports("scale", target):
        return ""
    recover_targets = active.deployments_for("recover_redis")
    if not recover_targets:
        return ""
    target_unhealthy = any(
        pod.get("namespace") == namespace and pod.get("deployment") == target
        and pod.get("ready", "").partition("/")[0] != pod.get("ready", "").partition("/")[2]
        for pod in snapshot.get("pods", [])
    ) or any(
        row.get("namespace") == namespace and row.get("target") == target
        and row.get("status") in {"queued", "running", "pending_approval"}
        for row in snapshot.get("threads", [])
    )
    if not target_unhealthy:
        return ""
    for dep in recover_targets:
        dep_pods = [
            pod for pod in snapshot.get("pods", [])
            if pod.get("namespace") == namespace and pod.get("deployment") == dep
        ]
        dep_ready = sum(_is_pod_ready(pod) for pod in dep_pods)
        dep_active = any(
            row.get("namespace") == namespace and row.get("target") == dep
            and row.get("status") != "resolved"
            for row in snapshot.get("threads", [])
        )
        if not dep_pods or dep_ready == 0 or dep_active:
            return f"级联依赖提示：`{namespace}/{dep}` 当前无就绪实例，可能是触发 `{target}` 异常的上游根因，建议优先排查或恢复 `{dep}`。"
    return ""


def _maybe_emit_turn_summary(change: Change, turn_id: str, cascade_note: str) -> None:
    siblings = [row for row in change.snapshot["threads"] if row.get("routerTurnThreadId") == turn_id]
    if len(siblings) < 2:
        return
    if any(row.get("status") in {"queued", "running"} for row in siblings):
        return
    summary_id = f"turn-summary:{turn_id}"
    if any(item.get("id") == summary_id for item in change.snapshot.get("routerTimeline", [])):
        return
    lines = []
    for row in siblings:
        label = OBSERVATION_LABELS.get((row.get("diagnostic") or {}).get("observation", ""), "诊断")
        snippet = (row.get("routerResult") or "").splitlines()[0] if row.get("routerResult") else "已完成检查"
        lines.append(f"- **{row['target']}（{label}）**：{snippet}")
    text = "已完成本轮多维排查汇总：\n\n" + "\n".join(lines)
    if cascade_note:
        text += "\n\n" + cascade_note
    item = {
        "id": summary_id,
        "timestamp": timestamp(),
        "threadId": turn_id,
        "kind": "message",
        "role": "router",
        "text": text,
        "threadIds": [row["id"] for row in siblings],
    }
    change.snapshot["routerTimeline"] = [*change.snapshot["routerTimeline"][-499:], item]
    change.emit("router.item", item, turn_id)


def append_running_observation(
    change: Change, lease: Lease, output: dict, elapsed: int, spill: dict | None, *, namespace: str | None = None,
) -> str:
    thread = lookup_thread(change.snapshot, lease.thread_id)
    resolved_ns = namespace or (thread.get("namespace") if thread else None) or NAMESPACE
    step = observation_trace(lease, output, elapsed, spill, namespace=resolved_ns)
    upsert_thread(change, {**thread, "steps": [*thread["steps"], step],
                          "durationMs": thread["durationMs"] + elapsed}, emit=False)
    change.emit("trace.step", {"threadId": lease.thread_id, "step": step}, lease.thread_id)
    change.emit("trace.delta", {
        "threadId": lease.thread_id,
        "stepId": step["id"],
        "text": f"（{OBSERVATION_LABELS[lease.observation]}完成）",
    }, lease.thread_id)
    return step["id"]


def enqueue(change: Change, *, target: str, objective: str, alert_name: str,
            severity="info", parent_id: str | None = None,
            observation: ObservationKind = "readiness", actor="Alertmanager",
            record_user_message: bool = True, router_turn_thread: str | None = None,
            thread_id: str | None = None, namespace: str = NAMESPACE,
            thinking_level: str | None = None,
            model: str | None = None,
            attachment_summaries: list[dict] | None = None,
            worker_attachments: list[dict] | None = None) -> str:
    thread_id = thread_id or uid("T-")
    worker_id = "Observer-" + thread_id[-6:]
    thread = {
        "id": thread_id, "namespace": namespace, "target": target, "objective": objective,
        "alertName": alert_name, "severity": severity, "status": "queued",
        "workerId": worker_id, "routingMode": "K3s read-only", "createdAt": timestamp(),
        "durationMs": 0, "totalTokens": 0, "steps": [], "pendingApproval": None, "postMortem": None,
        "metricsProfile": {"cpuSeries": [], "memorySeries": [], "errorSeries": [], "limitMi": 0, "labels": []},
    }
    if parent_id:
        thread["parentThreadId"] = parent_id
    if parent_id or router_turn_thread:
        thread["diagnostic"] = {"objective": objective, "target": target, "observation": observation}
    if router_turn_thread:
        thread["routerTurnThreadId"] = router_turn_thread
    if thinking_level:
        thread["thinkingLevel"] = thinking_level
    if model:
        thread["model"] = model
    if attachment_summaries:
        thread["attachments"] = attachment_summaries
    job = {
        "target": target, "observation": observation, "actor": actor,
        "available_at": 0, "expires": 0, "attempts": 0,
    }
    if thinking_level:
        job["thinkingLevel"] = thinking_level
    if model:
        job["model"] = model
    if worker_attachments:
        job["attachments"] = worker_attachments
    change.state["jobs"][thread_id] = job
    upsert_thread(change, thread)
    if record_user_message and actor != "Alertmanager":
        timeline(change, thread_id, objective, user=True, actor=actor)
    if not router_turn_thread:
        timeline(change, thread_id, f"已安排检查 {target} 的{OBSERVATION_LABELS[observation]}。", worker_id=worker_id)
    return thread_id


class Console:
    def __init__(self, store: Store, cluster=None, metrics_enabled=False, *, policy: ClusterPolicy | None = None):
        self.store = store
        self.cluster = cluster
        self.metrics_enabled = metrics_enabled
        self.policy = policy or load_policy()
        self.namespace = self.policy.namespace

    async def accept(self, alerts: list[Alert]) -> dict:
        now = time()
        accepted = []
        suppressed = []
        async with self.store.change() as change:
            seen = change.state["alerts"]
            if seen:
                seen = {key: value for key, value in seen.items() if value["expires"] > now}
                change.state["alerts"] = seen
            for alert in alerts:
                resolved_target = _resolve_alert_target(alert, change.snapshot, self.policy)
                previous = seen.get(alert.fingerprint)
                merged_pod_alert = False
                if previous is None:
                    matched = _match_pod_derived_alert(seen, alert, resolved_target)
                    if matched is not None:
                        _, matched_entry = matched
                        if alert.status == "firing":
                            previous = matched_entry
                            merged_pod_alert = True
                previous_start = previous.get("started_at") if previous else None
                start = alert.started_at
                stale = start is not None and previous_start is not None and start < previous_start
                same = previous is not None and (start is None or previous_start is None or start == previous_start)
                if alert.namespace != self.namespace:
                    rule = "namespace_scope"
                elif alert.name in {"Watchdog", "InfoInhibitor"}:
                    rule = "monitoring_noise"
                elif stale:
                    rule = "stale_notification"
                elif alert.status == "resolved":
                    rule = "resolved_notification"
                    if same and not previous.get("resolved") and (start is not None or previous_start is None):
                        thread_ref = previous.get("thread")
                        if thread_ref:
                            timeline(change, thread_ref, "Alertmanager 已报告告警解除。")
                            for entry in seen.values():
                                if entry.get("thread") == thread_ref:
                                    entry["resolved"] = True
                    if start is not None:
                        seen[alert.fingerprint] = {
                            "expires": now + ALERT_LIFECYCLE_SECONDS, "started_at": start, "resolved": True,
                            "namespace": alert.namespace, "name": alert.name, "target": resolved_target,
                            "from_pod": alert.from_pod,
                        }
                    elif previous is not None and previous_start is None and alert.fingerprint in seen:
                        del seen[alert.fingerprint]
                elif same or merged_pod_alert:
                    rule = "duplicate"
                    if not previous.get("resolved"):
                        if alert.fingerprint in seen:
                            tracked_start = start if start is not None else previous_start
                            ttl = ALERT_LIFECYCLE_SECONDS if tracked_start is not None else ALERT_WINDOW_SECONDS
                            previous.update(expires=now + ttl, started_at=tracked_start)
                        else:
                            ttl = ALERT_LIFECYCLE_SECONDS if start is not None else ALERT_WINDOW_SECONDS
                            previous["expires"] = max(previous["expires"], now + ttl)
                            seen[alert.fingerprint] = {
                                **previous, "expires": now + ttl, "started_at": start, "from_pod": alert.from_pod,
                            }
                else:
                    thread_id = enqueue(
                        change, target=resolved_target, objective=alert.name,
                        alert_name=alert.name, severity=alert.severity, namespace=self.namespace,
                    )
                    accepted.append(thread_id)
                    ttl = ALERT_LIFECYCLE_SECONDS if start is not None else ALERT_WINDOW_SECONDS
                    seen[alert.fingerprint] = {
                        "expires": now + ttl, "started_at": start, "thread": thread_id,
                        "namespace": alert.namespace, "name": alert.name, "target": resolved_target,
                        "from_pod": alert.from_pod,
                    }
                    continue
                suppressed.append({
                    "id": uid("alert-"), "time": timestamp(), "alert": alert.name,
                    "target": f"{alert.namespace}/{resolved_target}", "rule": rule,
                    "reason": {
                        "namespace_scope": "超出允许观测的命名空间",
                        "monitoring_noise": "监控系统状态信号",
                        "resolved_notification": "解除通知不启动新诊断",
                        "duplicate": "同一次告警已记录",
                        "stale_notification": "较早告警周期的迟到通知",
                    }[rule],
                })
            snapshot = change.snapshot
            snapshot["rawAlertCount"] += len(alerts)
            snapshot["suppressedCount"] += len(suppressed)
            snapshot["suppressedAlerts"] = (suppressed + snapshot["suppressedAlerts"])[:200]
            change.emit("fast_path.suppressed", {
                "rawDelta": len(alerts), "suppressedDelta": len(suppressed), "alerts": suppressed,
            })
        suppressed_by_rule: dict[str, int] = {}
        for item in suppressed:
            suppressed_by_rule[item["rule"]] = suppressed_by_rule.get(item["rule"], 0) + 1
        return {
            "received": len(alerts),
            "suppressed": len(suppressed),
            "suppressedByRule": suppressed_by_rule,
            "threadIds": accepted,
        }

    async def submit(self, objectives: list[str], actor: str, parent=None,
                     target: str | None = None, observation: ObservationKind = "readiness") -> list[str]:
        ids = []
        async with self.store.change() as change:
            if parent:
                source = lookup_thread(change.snapshot, parent)
                if not source:
                    raise LookupError(parent)
                target = target or source["target"]
            available = {pod["deployment"] for pod in change.snapshot["pods"]}
            for objective in objectives:
                names = sorted(set(re.findall(r"[a-z0-9][a-z0-9.-]*", objective)) & available)
                scope = target or (names[0] if len(names) == 1 else self.namespace)
                ids.append(enqueue(
                    change, target=scope, objective=objective, alert_name=objective[:120],
                    parent_id=parent, observation=observation, actor=actor, namespace=self.namespace,
                ))
        return ids

    async def submit_message(self, message: str, actor: str, *, context_thread_id: str | None = None,
                             thinking_level: str | None = None, model: str | None = None,
                             attachments: list[dict] | None = None) -> list[str]:
        attachment_summaries = [
            {
                "name": item["name"],
                "kind": item["kind"],
                "size": item["size"],
                **({"mimeType": item["mimeType"]} if item.get("mimeType") else {}),
                **({"preview": str(item.get("content") or "")[:240]} if item.get("content") else {}),
            }
            for item in (attachments or [])
        ] or None
        worker_attachments = [
            {
                "name": item["name"],
                "kind": item["kind"],
                "size": item["size"],
                **({"mimeType": item["mimeType"]} if item.get("mimeType") else {}),
                "content": str(item.get("content") or "")[:1800],
            }
            for item in (attachments or [])
        ] or None
        async with self.store.change() as change:
            tasks = plan_message(message, change.snapshot, self.namespace, actor=actor,
                                 context_thread_id=context_thread_id, policy=self.policy)
            ids = [uid("T-") for _ in tasks]
            timeline(
                change, ids[0], message, user=True, actor=actor, thread_ids=ids,
                thinking_level=thinking_level, model=model, attachments=attachment_summaries,
            )
            for thread_id, task in zip(ids, tasks, strict=True):
                enqueue(
                    change, target=task.target, objective=message, alert_name=message[:120],
                    parent_id=task.parent_id, observation=task.observation, actor=actor,
                    record_user_message=False, thread_id=thread_id, router_turn_thread=ids[0],
                    namespace=self.namespace, thinking_level=thinking_level, model=model,
                    attachment_summaries=attachment_summaries,
                    worker_attachments=worker_attachments,
                )
        return ids

    async def refresh_cluster(self) -> None:
        data = await self.cluster.snapshot()
        async with self.store.change() as change:
            snapshot = change.snapshot
            if data.pods != snapshot["pods"]:
                snapshot["pods"] = data.pods
                change.emit("pod.updated", data.pods)
            previous = {event["id"]: event for event in snapshot["events"]}
            for event in reversed(data.events):
                if previous.get(event["id"]) != event:
                    snapshot["events"] = [event, *(row for row in snapshot["events"] if row["id"] != event["id"])][:100]
                    change.emit("k8s.event", event)

    async def audit_log_read(self, name: str, actor: str) -> None:
        await self.audit_tool_read("tail_pod_logs", name, actor, "容器日志读取。")

    async def audit_tool_read(self, tool: str, target: str, actor: str, detail: str) -> None:
        async with self.store.change() as change:
            append_audit(
                change, actor=actor, thread_id="", tool=tool, target=f"{self.namespace}/{target}",
                risk="READ_ONLY", decision="observed", detail=detail,
            )

    def _watchdog(self, change: Change, worker_id: str, status: str, action: str, *, heartbeat_epoch: float | None = None) -> dict:
        now = time()
        workers = change.state.setdefault("workers", {})
        previous = workers.get(worker_id, {})
        last_heartbeat = (
            heartbeat_epoch
            if heartbeat_epoch is not None
            else (previous.get("heartbeat_epoch", now) if status in {"STALE", "OFFLINE"} else now)
        )
        row = {
            "id": worker_id, "time": timestamp(), "worker": worker_id,
            "heartbeat": f"{round(max(0.0, now - last_heartbeat))}s" if status in {"STALE", "OFFLINE"} else "now",
            "status": status, "loops": 0, "action": action,
        }
        row["loops"] = previous.get("loops", 0) + (status == "RUNNING" and previous.get("action") != action)
        if len(workers) >= 256 and worker_id not in workers:
            oldest = min(workers, key=lambda identifier: workers[identifier]["heartbeat_epoch"])
            del workers[oldest]
        workers[worker_id] = {"heartbeat_epoch": last_heartbeat, **row}
        change.snapshot["watchdogLogs"] = [
            row, *(item for item in change.snapshot["watchdogLogs"] if item.get("worker") != worker_id)
        ][:100]
        change.emit("watchdog.updated", row)
        return row

    async def worker_heartbeat(self, worker_id: str, *, min_interval: int = 0) -> None:
        now = time()
        workers = await self.store.list_workers()
        previous = workers.get(worker_id, {})
        if previous.get("status") == "IDLE" and now - previous.get("heartbeat_epoch", 0) < min_interval:
            return
        if previous.get("status") == "RUNNING" and now - previous.get("heartbeat_epoch", 0) <= 45:
            return
        row = {
            "id": worker_id, "time": timestamp(), "worker": worker_id,
            "heartbeat": "now", "status": "IDLE",
            "loops": previous.get("loops", 0), "action": "等待事务",
        }
        # Persist steady-state IDLE heartbeats on their own row to avoid locking console_projection.
        prev, updated = await self.store.upsert_worker_heartbeat(
            worker_id, now, "IDLE", row, only_if_not_running=True,
        )
        if updated and (prev is None or prev.get("status") != "IDLE"):
            async with self.store.change() as change:
                current_worker = change.state.get("workers", {}).get(worker_id)
                if current_worker and current_worker.get("status") != "IDLE":
                    return
                change.snapshot["watchdogLogs"] = [
                    row, *(item for item in change.snapshot["watchdogLogs"] if item.get("worker") != worker_id)
                ][:100]
                change.emit("watchdog.updated", row)

    async def sweep_watchdog(self, stale_after: int = 45, offline_after: int = 900) -> None:
        now = time()
        workers = await self.store.list_workers()
        jobs = (await self.store.state()).get("jobs", {})
        stale_targets = [
            (worker_id, previous)
            for worker_id, previous in workers.items()
            if now - previous.get("heartbeat_epoch", 0) > stale_after
            and previous.get("status") not in {"STALE", "OFFLINE"}
        ]
        offline_targets = [
            (worker_id, previous)
            for worker_id, previous in workers.items()
            if now - previous.get("heartbeat_epoch", 0) > offline_after
            and previous.get("status") != "OFFLINE"
        ]
        prune_ids = [
            worker_id for worker_id, previous in workers.items()
            if now - previous.get("heartbeat_epoch", 0) > 86_400
            and previous.get("status") in {"STALE", "OFFLINE"}
        ]
        expired_jobs = any(0 < job["expires"] <= now for job in jobs.values())
        if not (stale_targets or offline_targets or prune_ids or expired_jobs):
            return
        async with self.store.change() as change:
            for worker_id, previous in change.state.setdefault("workers", {}).items():
                elapsed = now - previous.get("heartbeat_epoch", 0)
                if elapsed > offline_after and previous.get("status") != "OFFLINE":
                    self._watchdog(change, worker_id, "OFFLINE", "长时间未收到心跳，已标记离线")
                elif elapsed > stale_after and previous.get("status") not in {"STALE", "OFFLINE"}:
                    self._watchdog(change, worker_id, "STALE", "未收到心跳，等待任务租约恢复")
            for worker_id in prune_ids:
                change.state.setdefault("workers", {}).pop(worker_id, None)
            for thread_id, job in list(change.state["jobs"].items()):
                if 0 < job["expires"] <= now:
                    self._interrupt(change, thread_id, job, "Worker 租约到期", delay=0)

    async def cancel_queued(self, thread_id: str, actor: str) -> dict:
        async with self.store.change() as change:
            thread = lookup_thread(change.snapshot, thread_id)
            if thread is None:
                raise LookupError(thread_id)
            job = change.state.get("jobs", {}).get(thread_id)
            if thread.get("status") != "queued" or not job or job.get("expires", 0) > time():
                raise ValueError("仅可取消尚在排队中的诊断事务。")
            del change.state["jobs"][thread_id]
            cancelled_step = {
                "id": uid("step-"), "role": "值班人员", "roleType": "human",
                "timestamp": timestamp(), "latencyMs": 0, "tokens": 0,
                "thinking": f"{actor} 已取消排队中的诊断任务。",
            }
            updated = {
                **thread,
                "status": "resolved",
                "outcome": "cancelled",
                "retryAt": None,
                "steps": [*thread["steps"], cancelled_step],
                "postMortem": f"## 已取消\n\n操作员已取消 `{self.namespace}/{thread['target']}` 的排队诊断任务。",
            }
            if thread.get("routerTurnThreadId"):
                updated["routerResult"] = "任务已由操作员取消。"
            upsert_thread(change, updated)
            append_audit(
                change, actor=actor, thread_id=thread_id, tool="dispatch_worker_thread",
                target=f"{self.namespace}/{thread['target']}", risk="READ_ONLY",
                decision="cancelled", detail="取消排队中的诊断事务", emit_thread=thread_id,
            )
            if turn_id := updated.get("routerTurnThreadId"):
                _maybe_emit_turn_summary(change, turn_id, _cascade_note(change.snapshot, thread["target"], policy=self.policy))
            else:
                timeline(change, thread_id, "已取消排队中的诊断任务。")
            return updated

    async def lease(self, worker_id: str = "Observer-local", *, external: bool = False) -> Lease | None:
        hinted = await self.store.next_diagnostic()
        async with self.store.change() as change:
            now = time()
            jobs = change.state["jobs"]
            scheduled = dict.fromkeys((hinted, *jobs)) if hinted in jobs else tuple(jobs)
            for thread_id in scheduled:
                job = jobs[thread_id]
                if job["expires"] > now or job.get("available_at", 0) > now:
                    continue
                if job["attempts"] >= MAX_OBSERVATION_ATTEMPTS:
                    self._interrupt(change, thread_id, job, "Worker 租约到期", delay=0)
                    continue
                thread = lookup_thread(change.snapshot, thread_id)
                if thread is None:
                    continue
                generation = uid("lease-")
                for key in _LEASE_SCOPED_JOB_KEYS:
                    job.pop(key, None)
                job.update(generation=generation, expires=now + (120 if external else LEASE_SECONDS),
                           attempts=job["attempts"] + 1, external=external, started_at=now)
                if external:
                    thread = {**thread, "workerId": worker_id, "routingMode": "Norma read-only",
                              "agentTeam": agent_team(lead_status="running", timestamp_value=timestamp())}
                thread = {key: value for key, value in thread.items() if key != "retryAt"}
                upsert_thread(change, {**thread, "status": "running"})
                job["worker_id"] = worker_id
                self._watchdog(change, worker_id, "RUNNING", f"处理 {thread_id}")
                return Lease(thread_id, generation, worker_id, job["target"], job["observation"],
                             job["attempts"], thread["objective"])
        return None

    async def finish(self, lease: Lease, result, elapsed: int, *, model_summary: str = "", tokens: int = 0,
                     execution_trace: list[dict] | None = None,
                     external_agent_team: list[dict] | None = None) -> bool:
        async with self.store.change() as change:
            job = change.state["jobs"].get(lease.thread_id)
            if not job or job.get("generation") != lease.generation or job.get("expires", 0) <= time():
                return False
            thread = lookup_thread(change.snapshot, lease.thread_id)
            if job.get("external"):
                members = {member.get("role"): member for member in thread.get("agentTeam", [])}
                reports = external_agent_team or []
                if [report.get("role") for report in reports] != [
                    "diagnostician", "recovery_reviewer",
                ]:
                    return False
                if any(members.get(role, {}).get("status") != "completed"
                       for role in ("diagnostician", "recovery_reviewer")):
                    return False
                if any(
                    not members[report["role"]].get("summary", "").strip()
                    or report["summary"] != members[report["role"]]["summary"]
                    or report["usage"]["inputTokens"] + report["usage"]["outputTokens"]
                    != members[report["role"]].get("totalTokens", 0)
                    for report in reports
                ):
                    return False
                agent_report = (
                    "\n\n### 独立子智能体复核\n\n"
                    + "\n\n".join(
                        f"**{members[role]['label']}**\n\n{members[role]['summary']}"
                        for role in ("diagnostician", "recovery_reviewer")
                    )
                )
                agent_team_rows = [
                    {**member, "status": "completed", "finishedAt": timestamp(),
                     "summary": model_summary or member.get("summary", ""),
                     "totalTokens": tokens}
                    if member.get("role") == "lead" else member
                    for member in thread.get("agentTeam", [])
                ]
            else:
                agent_report = ""
                agent_team_rows = thread.get("agentTeam", [])
            tool = OBSERVATION_TOOLS[lease.observation]
            observed = result is not None and not result.output.get("unavailable")
            steps = list(thread["steps"])
            step = next((row for row in steps if row["id"] == job.get("observationStepId")), None)
            if step is None:
                spill_meta = job.get("spillMeta")
                if result and result.spill:
                    spill = result.spill
                    await change.save_spill(spill)
                    spill_meta = {"refId": spill["refId"], "totalLines": spill["totalLines"],
                                  "inlineTokens": spill["compressedTokens"], "ratio": spill["compressionRatio"]}
                step = observation_trace(
                    lease, result.output if result else None, elapsed, spill_meta, namespace=self.namespace,
                )
                steps.append(step)
            summary = step["thinking"]
            cascade_note = _cascade_note(change.snapshot, lease.target, policy=self.policy)
            report = (
                f"## K3s 观测记录\n\n- 范围：`{self.namespace}/{lease.target}`\n"
                f"- 工具：`{tool}`\n- 结果：{summary}\n\n本次任务仅采集观测，不执行集群变更。"
            )
            if cascade_note:
                report += "\n\n" + cascade_note
            thread = {
                **thread, "status": "resolved", "steps": steps,
                "postMortem": report + agent_report, "resourceRefs": result.resource_refs if result else [],
                **({"agentTeam": agent_team_rows} if agent_team_rows else {}),
            }
            if model_summary:
                summary_step_id = uid("step-")
                steps.append({
                    "id": summary_step_id, "role": thread["workerId"], "roleType": "worker",
                    "timestamp": timestamp(), "latencyMs": max(0, elapsed - step["latencyMs"]),
                    "tokens": tokens, "thinking": model_summary,
                    **({"executionTrace": execution_trace} if execution_trace else {}),
                })
                thread["totalTokens"] += tokens
                thread["postMortem"] += "\n\n### 模型生成的诊断摘要\n\n" + model_summary
            thread["durationMs"] = sum(row["latencyMs"] for row in steps)
            if result and result.metrics_profile:
                thread["metricsProfile"] = result.metrics_profile
            if not observed:
                thread["outcome"] = "observation_unavailable"
            if thread.get("routerTurnThreadId"):
                base_router = f"{summary}\n\n{model_summary}" if observed and model_summary else summary
                thread["routerResult"] = f"{base_router}\n\n{cascade_note}" if cascade_note else base_router
            upsert_thread(change, thread)
            if turn_id := thread.get("routerTurnThreadId"):
                _maybe_emit_turn_summary(change, turn_id, cascade_note)
            append_audit(
                change, actor=job["actor"], thread_id=lease.thread_id, tool=tool,
                target=f"{self.namespace}/{lease.target}", risk="READ_ONLY",
                decision="observed" if observed else "unavailable", detail=summary,
                emit_thread=lease.thread_id,
            )
            if not thread.get("routerTurnThreadId"):
                timeline(change, lease.thread_id, (model_summary or summary) if observed else summary)
            self._watchdog(change, lease.worker_id, "IDLE", "等待事务")
            del change.state["jobs"][lease.thread_id]
        return True

    async def retry(self, lease: Lease, error: str) -> bool:
        async with self.store.change() as change:
            job = change.state["jobs"].get(lease.thread_id)
            if not job or job.get("generation") != lease.generation or job["expires"] <= time():
                return False
            delay = min(2 ** min(lease.attempts - 1, 7), 120)
            self._interrupt(change, lease.thread_id, job, error, delay=delay)
            if lease.attempts < MAX_OBSERVATION_ATTEMPTS:
                self._watchdog(change, lease.worker_id, "IDLE", f"{delay} 秒后重试 {lease.thread_id}")
        return True

    def _interrupt(self, change: Change, thread_id: str, job: dict, reason: str, *, delay: int) -> None:
        thread = lookup_thread(change.snapshot, thread_id)
        if thread is None:
            del change.state["jobs"][thread_id]
            change.touch()
            return
        if job["attempts"] >= MAX_OBSERVATION_ATTEMPTS:
            message = f"诊断已熔断。Worker 连续 {job['attempts']} 次未完成观测，可创建新事务复查。"
            team = thread.get("agentTeam", [])
            if team:
                ended = timestamp()
                team = [{**member, "status": "failed", "finishedAt": ended,
                         "summary": member.get("summary") or "本次诊断已达到重试上限。"}
                        for member in team]
            upsert_thread(change, {**thread, "status": "resolved", "postMortem": "## 诊断中止\n\n" + message,
                                   "outcome": "diagnosis_failed", "retryAt": None,
                                   **({"routerResult": message} if thread.get("routerTurnThreadId") else {}),
                                   **({"agentTeam": team} if team else {})})
            if turn_id := thread.get("routerTurnThreadId"):
                _maybe_emit_turn_summary(change, turn_id, _cascade_note(change.snapshot, thread["target"], policy=self.policy))
            else:
                timeline(change, thread_id, message)
            self._watchdog(change, job["worker_id"], "CIRCUIT_BROKEN", f"已停止重试 {thread_id}")
            del change.state["jobs"][thread_id]
            return
        job.update(expires=0, generation=None, available_at=time() + delay, lastError=reason[:120])
        for key in _LEASE_SCOPED_JOB_KEYS:
            job.pop(key, None)
        upsert_thread(change, {**thread, "status": "queued", "retryAt": datetime.fromtimestamp(job['available_at'], UTC).isoformat() if delay else None,
                               **({"agentTeam": agent_team(lead_status="queued")} if job.get("external") else {})})
        if delay == 0:
            timeline(change, thread_id, "Worker 租约到期，事务已重新排队。")
        elif job["attempts"] in {1, 4}:
            timeline(change, thread_id, f"诊断暂未完成，将在 {delay} 秒后重试。")

    async def renew_lease(self, lease: Lease, *, external: bool = False) -> bool:
        async with self.store.change() as change:
            job = change.state["jobs"].get(lease.thread_id)
            now = time()
            if (not job or job.get("generation") != lease.generation or job.get("expires", 0) <= now
                    or job.get("worker_id") != lease.worker_id or bool(job.get("external")) != external):
                return False
            if not external:
                job["expires"] = now + LEASE_SECONDS
            self._watchdog(change, lease.worker_id, "RUNNING", f"处理 {lease.thread_id}")
            return True

    async def _keep_lease(self, lease: Lease) -> None:
        while True:
            await asyncio.sleep(20)
            if not await self.renew_lease(lease):
                return

    async def collect(self, lease: Lease, *, metric_timeout: float = 12) -> Observation:
        result = await self.cluster.observe(lease.target, lease.observation)
        if self.metrics_enabled and lease.observation == "readiness":
            try:
                async with asyncio.timeout(metric_timeout):
                    metrics = await self.cluster.observe(lease.target, "metrics")
                result = replace(result, metrics_profile=metrics.metrics_profile,
                                 output={**result.output, "prometheus": metrics.output})
            except Exception as exc:
                logger.warning("Prometheus observation unavailable (%s)", type(exc).__name__)
        return result

    async def run_one(self, worker_id: str = "Observer-local") -> bool:
        if self.cluster is None:
            return False
        lease = await self.lease(worker_id)
        if not lease:
            return False
        result = None
        started = monotonic()
        heartbeat = asyncio.create_task(self._keep_lease(lease))
        try:
            async with asyncio.timeout(60):
                result = await self.collect(lease)
        except ResourceNotFound:
            result = Observation({"unavailable": f"目标在 {self.namespace} 中不存在"}, [])
        except Exception as exc:
            logger.warning("K3s observation unavailable (%s)", type(exc).__name__)
            await self.retry(lease, type(exc).__name__)
            return True
        finally:
            heartbeat.cancel()
            await asyncio.gather(heartbeat, return_exceptions=True)
        await self.finish(lease, result, round((monotonic() - started) * 1000))
        return True
