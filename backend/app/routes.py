import asyncio
import hashlib
import json
from datetime import datetime
from hmac import compare_digest
from time import monotonic
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Header, HTTPException, Path, Query, Request, Response
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, ValidationError

from app.action_routes import ExecutorUnavailable
from app.auth import Operator, require_operator
from app.cluster import ClusterUnavailable, ResourceNotFound
from app.console import Alert, Console, NAMESPACE, lookup_thread, valid_name
from app.history import read_session_history
from app.metrics import compute_live_benchmark
from app.observations import ObservationKind
from app.relay import bounded_evidence
from app.router_intent import (
    RouterMessageRejected,
    is_action_preview_request,
    plan_action_preview,
)
from app.store import timestamp
from app.tools import RUNNABLE, catalog

router = APIRouter()
Authenticated = Annotated[Operator, Depends(require_operator)]
Identifier = Annotated[str, Path(pattern=r"^[A-Za-z0-9-]{1,64}$")]
Cursor = Annotated[str, Query(pattern=r"^(0|[1-9][0-9]{0,17})$")]
Objective = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300)]


class Batch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    objectives: list[Objective] = Field(min_length=1, max_length=8)
    threadId: str | None = Field(default=None, max_length=64)


ThinkingLevelLiteral = Literal["none", "low", "mid", "high", "max", "ultra"]


class RouterAttachmentInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120, pattern=r"^[^\x00\r\n]+$")]
    kind: Literal["text", "image"]
    mimeType: Annotated[str | None, StringConstraints(strip_whitespace=True, min_length=1, max_length=80, pattern=r"^[^\x00\r\n]+$")] = None
    size: Annotated[int, Field(strict=True, ge=0, le=10 * 1024 * 1024)]
    content: Annotated[str, StringConstraints(max_length=8000, pattern=r"^[^\x00]*$")]


class RelayModelBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    model: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=128, pattern=r"^[A-Za-z0-9._:/-]{1,128}$")]


class OptimizePromptBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    systemPrompt: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=48000, pattern=r"^[^\x00]*$")]
    userInput: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=16000, pattern=r"^[^\x00]*$")]
    model: Annotated[str | None, StringConstraints(strip_whitespace=True, min_length=1, max_length=128, pattern=r"^[A-Za-z0-9._:/-]{1,128}$")] = None
    reasoningEffort: Literal["off", "inherit", "low", "high", "max"] = "off"
    maxOutputTokens: Annotated[int, Field(strict=True, ge=64, le=8192)] = 2048
    timeoutMs: Annotated[int, Field(strict=True, ge=3000, le=180000)] = 30000
    stream: bool = False


class RouterMessage(BaseModel):
    model_config = ConfigDict(extra="forbid")

    message: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000, pattern=r"^[^\x00]*$")]
    contextThreadId: Annotated[str | None, Field(pattern=r"^[A-Za-z0-9-]{1,64}$")] = None
    thinkingLevel: ThinkingLevelLiteral | None = None
    model: Annotated[str | None, StringConstraints(strip_whitespace=True, min_length=1, max_length=128, pattern=r"^[A-Za-z0-9._:/-]{1,128}$")] = None
    attachments: list[RouterAttachmentInput] = Field(default_factory=list, max_length=4)


class Diagnostic(BaseModel):
    objective: Objective
    target: str = Field(min_length=1, max_length=253)
    observation: ObservationKind


class ToolRunInput(BaseModel):
    target: Annotated[str, StringConstraints(pattern=r"^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$")]


class McpCallInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    serverId: Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9_-]{4,64}$")]
    toolName: Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9_.:/-]{1,128}$")]
    arguments: dict[str, object] = Field(default_factory=dict)
    threadId: Annotated[str | None, Field(pattern=r"^[A-Za-z0-9-]{1,64}$")] = None


class AlertPayload(BaseModel):
    status: Literal["firing", "resolved"]
    labels: dict[str, str] = Field(max_length=64)
    fingerprint: str | None = Field(default=None, max_length=128)
    startsAt: str = Field(default="", max_length=64)

    def normalized(self, default_target: str = NAMESPACE) -> Alert:
        labels = self.labels
        namespace = labels.get("namespace", "")
        explicit = next((labels[key] for key in ("deployment", "workload") if valid_name(labels.get(key, ""))), "")
        pod_target = labels.get("pod", "") if not explicit and valid_name(labels.get("pod", "")) else ""
        target = explicit or pod_target or default_target
        name = labels.get("alertname", "UnknownAlert")[:120]
        fingerprint = hashlib.sha256(json.dumps(
            [namespace, name, target, self.fingerprint or sorted(labels.items())],
            ensure_ascii=True,
        ).encode()).hexdigest()
        severity = labels.get("severity", "info")
        try:
            started = datetime.fromisoformat(self.startsAt)
            start = started.timestamp() if started.tzinfo is not None and started.year > 1 else None
        except (ValueError, OverflowError, OSError):
            start = None
        return Alert(fingerprint, self.status, name, namespace[:253], target,
                     severity if severity in {"critical", "warning", "info"} else "info", start,
                     from_pod=bool(pod_target))


class AlertBatch(BaseModel):
    alerts: list[AlertPayload] = Field(max_length=256)


def console(request: Request) -> Console:
    instance = request.app.state.console
    if instance is None:
        raise HTTPException(503, "Console database is unavailable")
    return instance


@router.get("/auth/session")
async def session(operator: Authenticated) -> dict:
    return {"subject": operator.subject, "roles": sorted(operator.roles),
            **({"displayName": operator.display_name} if operator.display_name else {})}


@router.get("/console/snapshot")
async def snapshot(request: Request, _: Authenticated) -> dict:
    data = await console(request).store.snapshot()
    notifier = getattr(request.app.state, "webhook_notifier", None)
    notification_settings = await notifier.public_config() if notifier is not None else data.get("notificationSettings")
    return {
        **data,
        **({"notificationSettings": notification_settings} if notification_settings is not None else {}),
        "capabilities": {
            "scaleApproval": request.app.state.approvals is not None,
            "remediationApproval": bool(request.app.state.approvals and request.app.state.approvals.remediation),
            "normaWorker": getattr(request.app.state, "relay", None) is not None,
        },
    }


@router.get("/benchmark/live")
async def live_benchmark(request: Request, response: Response, _: Authenticated) -> dict:
    instance = console(request)
    response.headers["Cache-Control"] = "no-store"
    return compute_live_benchmark(await instance.store.state(), getattr(request.app.state, "metrics", None))


@router.get("/console/availability")
async def availability(request: Request, response: Response, _: Authenticated) -> dict:
    instance = console(request)
    cluster_check = request.app.state.readiness_checks.get("cluster")
    cluster = "disabled" if instance.cluster is None else "unavailable"
    if cluster_check and instance.cluster is not None:
        try:
            async with asyncio.timeout(1):
                if await cluster_check():
                    cluster = "ready"
        except (OSError, TimeoutError):
            pass
    relay = request.app.state.relay
    model_relay = "disabled"
    catalog = {"activeModel": "", "models": []}
    if relay is not None:
        model_relay = "online" if await relay.online(team_scope=True) else "offline"
        if hasattr(relay, "model_catalog"):
            catalog = relay.model_catalog()
    response.headers["Cache-Control"] = "no-store"
    payload = {"cluster": cluster, "modelRelay": model_relay}
    if catalog.get("activeModel"):
        payload["activeModel"] = catalog["activeModel"]
    if catalog.get("models"):
        payload["models"] = catalog["models"]
    return payload


@router.get("/tools")
async def list_tools(request: Request, _: Authenticated) -> dict:
    instance = console(request)
    targets = []
    if instance.cluster:
        try:
            targets = await instance.cluster.tool_targets()
        except ClusterUnavailable:
            raise HTTPException(503, "Tool target inventory is temporarily unavailable") from None
    relay = getattr(request.app.state, "relay", None)
    mcp_tools = relay.mcp_tools() if relay is not None and hasattr(relay, "mcp_tools") else []
    team_enabled = bool(request.app.state.settings.worker_token and relay)
    policy = request.app.state.settings.active_policy()
    return {
        "tools": catalog(
            instance.cluster is not None, instance.metrics_enabled, request.app.state.approvals,
            agent_team_enabled=team_enabled, policy=policy, mcp_tools=mcp_tools,
        ),
        "targets": targets,
        **({"mcpTools": mcp_tools} if mcp_tools else {}),
    }


@router.post("/relay/active-model")
async def set_relay_active_model(request: Request, operator: Authenticated, body: RelayModelBody) -> dict:
    relay = getattr(request.app.state, "relay", None)
    if relay is None:
        raise HTTPException(409, "Model relay is disabled")
    return await relay.set_active_model(body.model)


@router.post("/relay/optimize-prompt", response_model=None)
async def optimize_prompt_via_relay(request: Request, operator: Authenticated, body: OptimizePromptBody) -> Response | dict:
    relay = getattr(request.app.state, "relay", None)
    if relay is None:
        raise HTTPException(409, "Model relay is disabled")
    if not hasattr(relay, "optimize_prompt"):
        raise HTTPException(503, "Desktop model relay is offline")
    payload = {
        "systemPrompt": body.systemPrompt,
        "userInput": body.userInput,
        **({"model": body.model} if body.model else {}),
        "reasoningEffort": body.reasoningEffort,
        "maxOutputTokens": body.maxOutputTokens,
        "timeoutMs": body.timeoutMs,
        **({"stream": True} if body.stream else {}),
    }
    timeout = max(5.0, min(body.timeoutMs / 1000.0 + 5.0, 120.0))
    if body.stream and hasattr(relay, "optimize_prompt_stream"):
        async def sse():
            async for chunk in relay.optimize_prompt_stream(payload, timeout=timeout):
                yield f"data: {json.dumps(chunk, ensure_ascii=False)}\n\n"
        return StreamingResponse(sse(), media_type="text/event-stream", headers={"Cache-Control": "no-cache"})
    return await relay.optimize_prompt(payload, timeout=timeout)


@router.post("/relay/mcp/call")
async def call_relay_mcp_tool(request: Request, operator: Authenticated, body: McpCallInput) -> dict:
    relay = getattr(request.app.state, "relay", None)
    if relay is None:
        raise HTTPException(409, "Model relay is disabled")
    result = await relay.call_mcp_tool(body.serverId, body.toolName, body.arguments)
    instance = console(request)
    detail = f"MCP 只读查询 {result['serverName']}/{body.toolName}（{result['durationMs']} ms）"
    await instance.audit_tool_read(f"mcp:{body.serverId}:{body.toolName}", "desktop-mcp", operator.subject, detail)
    if body.threadId:
        async with instance.store.change() as change:
            thread = lookup_thread(change.snapshot, body.threadId)
            if thread is not None:
                from app.console import uid, upsert_thread
                step = {
                    "id": uid("step-"),
                    "role": operator.subject,
                    "roleType": "human",
                    "timestamp": timestamp(),
                    "latencyMs": result["durationMs"],
                    "tokens": 0,
                    "thinking": detail,
                    "toolCall": {
                        "id": uid("mcp-"),
                        "name": f"mcp:{result['serverName']}:{body.toolName}",
                        "risk": "READ_ONLY",
                        "args": bounded_evidence(body.arguments),
                        "output": {"content": result["content"], "isError": result["isError"]},
                    },
                }
                upsert_thread(change, {**thread, "steps": [*thread["steps"], step]}, emit=False)
                change.emit("trace.step", {"threadId": body.threadId, "step": step}, body.threadId)
    return result


@router.post("/tools/{tool_id}/run")
async def run_tool(request: Request, operator: Authenticated, body: ToolRunInput,
                   tool_id: Annotated[str, Path(pattern=r"^[a-z][a-z0-9_]{0,63}$")]) -> dict:
    instance = console(request)
    definition = RUNNABLE.get(tool_id)
    if not definition:
        raise HTTPException(404, "Direct read-only tool not found")
    kind, label = definition
    if instance.cluster is None or (kind == "metrics" and not instance.metrics_enabled):
        raise HTTPException(503, "Tool is unavailable")
    started = monotonic()
    try:
        async with asyncio.timeout(20):
            if body.target not in await instance.cluster.tool_targets():
                raise ResourceNotFound(body.target)
            observation = await instance.cluster.observe(body.target, kind)
    except ResourceNotFound:
        raise HTTPException(404, f"The workload or related resource was not found in {instance.namespace}") from None
    except (ClusterUnavailable, TimeoutError):
        raise HTTPException(503, "Observation temporarily unavailable") from None
    result = bounded_evidence(observation.output)
    if kind == "logs" and observation.spill:
        result["lines"] = observation.spill.get("lines", [])[-50:]
    await instance.audit_tool_read(tool_id, body.target, operator.subject, label)
    return {"toolId": tool_id, "target": body.target, "summary": label, "result": result,
            "durationMs": round((monotonic() - started) * 1000), "observedAt": timestamp()}


@router.get("/events/stream")
async def stream(
    request: Request,
    _: Authenticated,
    after: Cursor = "0",
    thread_id: Annotated[str | None, Query(max_length=64)] = None,
    last_event_id: Annotated[str | None, Header()] = None,
) -> StreamingResponse:
    if last_event_id is not None:
        if not last_event_id.isascii() or not last_event_id.isdecimal() or len(last_event_id) > 18:
            raise HTTPException(400, "Invalid event cursor")
        after = last_event_id
    store = console(request).store
    if int(after) > int((await store.snapshot())["cursor"]):
        raise HTTPException(409, "Cursor is ahead of the current console snapshot")

    async def publish():
        cursor = int(after)
        loop = asyncio.get_running_loop()
        deadline = loop.time() + 45
        heartbeat = loop.time() + 10
        notifier = store.notifier
        metrics = getattr(request.app.state, "metrics", None)
        subscription = None
        wake = None
        sse_counted = False
        try:
            if metrics:
                metrics.inc_sse()
                sse_counted = True
            if notifier:
                try:
                    subscription = notifier.subscribe()
                except Exception:
                    subscription = None
            yield ": connected\n\n"
            while loop.time() < deadline and not await request.is_disconnected():
                if subscription and wake is None:
                    wake = asyncio.create_task(anext(subscription))
                    await asyncio.sleep(0)
                events = await store.events_after(cursor, thread_id)
                for event in events:
                    cursor = int(event["id"])
                    yield f"id: {cursor}\ndata: {json.dumps(event, ensure_ascii=False)}\n\n"
                if events:
                    continue
                timeout = max(0.1, min(10, heartbeat - loop.time()))
                if wake is None:
                    await asyncio.sleep(min(0.5, timeout))
                else:
                    done, _ = await asyncio.wait({wake}, timeout=timeout)
                    if done:
                        try:
                            wake.result()
                        except Exception:
                            try:
                                await subscription.aclose()
                            except Exception:
                                pass
                            subscription = None
                        wake = None
                if loop.time() >= heartbeat:
                    heartbeat = loop.time() + 10
                    yield ": heartbeat\n\n"
        finally:
            if metrics and sse_counted:
                metrics.dec_sse()
            if wake:
                wake.cancel()
                await asyncio.gather(wake, return_exceptions=True)
            if subscription:
                try:
                    await subscription.aclose()
                except Exception:
                    pass

    return StreamingResponse(publish(), media_type="text/event-stream", headers={
        "Cache-Control": "no-cache, no-store", "X-Accel-Buffering": "no",
    })


@router.get("/threads/{thread_id}")
async def thread(request: Request, thread_id: Identifier, _: Authenticated) -> dict:
    item = lookup_thread(await console(request).store.snapshot(), thread_id)
    if item is None:
        raise HTTPException(404, "Thread not found")
    return item


@router.get("/sessions/{session_id}")
async def session_history(request: Request, response: Response, session_id: Identifier, _: Authenticated) -> dict:
    instance = console(request)
    history = await read_session_history(instance.store, session_id, namespace=instance.namespace)
    if history is None:
        raise HTTPException(404, "Session not found")
    response.headers["Cache-Control"] = "no-store"
    return history


@router.post("/router/tasks", status_code=202)
async def submit(request: Request, body: RouterMessage | Batch, operator: Authenticated) -> dict:
    instance = console(request)
    try:
        if isinstance(body, RouterMessage):
            preview_id = await _router_action_preview(request, instance, body, operator.subject)
            attachment_docs = [item.model_dump(exclude_none=True) for item in body.attachments] if body.attachments else None
            ids = ([preview_id] if preview_id else
                   await instance.submit_message(
                       body.message,
                       operator.subject,
                       context_thread_id=body.contextThreadId,
                       thinking_level=body.thinkingLevel,
                       model=body.model,
                       attachments=attachment_docs,
                   ))
        else:
            ids = await instance.submit(body.objectives, operator.subject, parent=body.threadId)
    except RouterMessageRejected as error:
        raise HTTPException(422, str(error)) from None
    except LookupError:
        raise HTTPException(404, "Thread not found") from None
    return {"threadIds": ids}


async def _router_action_preview(request: Request, instance: Console, body: RouterMessage, actor: str) -> str | None:
    if not is_action_preview_request(body.message):
        return None
    preview = plan_action_preview(body.message, await instance.store.snapshot(), instance.namespace,
                                  actor=actor, context_thread_id=body.contextThreadId, policy=instance.policy)
    if preview is None:
        return None
    service = request.app.state.approvals
    if service is None or (preview.kind != "scale" and not service.remediation):
        raise HTTPException(409, "当前环境未启用该类变更审批。")
    try:
        if preview.kind == "scale":
            assert preview.replicas is not None
            kwargs = {"deployment": preview.deployment} if preview.deployment else {}
            await service.propose_scale(preview.thread_id, preview.replicas, actor, message=body.message, **kwargs)
        else:
            kwargs = {"memory_mib": preview.memory_mib}
            if preview.deployment:
                kwargs["deployment"] = preview.deployment
            await service.propose_remediation(preview.thread_id, preview.kind, actor, message=body.message, **kwargs)
    except ExecutorUnavailable:
        raise HTTPException(503, "暂时无法生成变更预览，请稍后重试。") from None
    except ValueError:
        raise HTTPException(409, "当前事务或工作负载状态无法生成该变更预览，请核对已有审批、副本数或版本历史。") from None
    return preview.thread_id


@router.post("/threads/{thread_id}/children", status_code=202)
async def child(request: Request, thread_id: Identifier, body: Diagnostic, operator: Authenticated) -> dict:
    if not valid_name(body.target):
        raise HTTPException(422, "Invalid Kubernetes resource name")
    try:
        ids = await console(request).submit([body.objective], operator.subject, parent=thread_id,
                                            target=body.target, observation=body.observation)
    except LookupError:
        raise HTTPException(404, "Thread not found") from None
    return {"threadId": ids[0]}


@router.get("/spill/{ref_id}")
async def spill(request: Request, ref_id: Identifier, _: Authenticated, cursor: Cursor = "0") -> dict:
    content = await console(request).store.spill(ref_id)
    if content is None:
        raise HTTPException(404, "Log reference not found")
    offset = int(cursor)
    lines = content["lines"]
    if offset > len(lines) or offset % 50:
        raise HTTPException(400, "Invalid log cursor")
    page = {**content, "lines": lines[offset:offset + 50]}
    if offset + 50 < len(lines):
        page["nextCursor"] = str(offset + 50)
    return page


@router.post("/threads/{thread_id}/cancel", status_code=200)
async def cancel_thread(request: Request, thread_id: Identifier, operator: Authenticated) -> dict:
    try:
        updated = await console(request).cancel_queued(thread_id, operator.subject)
        return {"cancelled": True, "threadId": updated["id"]}
    except LookupError:
        raise HTTPException(404, "Thread not found") from None
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from None


@router.get("/pods/{name}/logs")
async def pod_logs(
    request: Request,
    name: Annotated[str, Path(max_length=253)],
    operator: Authenticated,
    previous: bool = Query(False),
) -> dict:
    instance = console(request)
    if not valid_name(name):
        raise HTTPException(422, "Invalid Pod name")
    if not any(row["name"] == name for row in (await instance.store.snapshot())["pods"]):
        raise HTTPException(404, "Pod not found")
    if instance.cluster is None:
        raise HTTPException(503, "Cluster is unavailable")
    try:
        result = (
            await instance.cluster.pod_logs(name, previous=True)
            if previous
            else await instance.cluster.pod_logs(name)
        )
    except ResourceNotFound:
        raise HTTPException(404, "Pod not found") from None
    except ClusterUnavailable:
        raise HTTPException(503, "Cluster is unavailable") from None
    if result.spill and result.spill["podName"] != name:
        raise HTTPException(404, "Pod not found")
    await instance.audit_log_read(name, operator.subject)
    previous_unavailable = bool(previous and result.output.get("unavailable") == "previous_not_found")
    return {
        "lines": result.spill["lines"] if result.spill else [],
        "previous": previous,
        "previousUnavailable": previous_unavailable,
    }


@router.post("/webhooks/alertmanager", status_code=202)
async def webhook(request: Request) -> dict:
    expected = request.app.state.settings.alertmanager_token
    values = request.headers.getlist("authorization")
    scheme, _, provided = values[0].partition(" ") if len(values) == 1 else ("", "", "")
    if expected is None or scheme.lower() != "bearer" or not compare_digest(
        provided.encode("utf-8"), expected.get_secret_value().encode("utf-8"),
    ):
        raise HTTPException(401, "Valid webhook authentication is required")
    raw = bytearray()
    async for chunk in request.stream():
        raw.extend(chunk)
        if len(raw) > 256 * 1024:
            raise HTTPException(413, "Webhook body exceeds 256 KiB")
    try:
        payload = AlertBatch.model_validate_json(raw)
    except ValidationError:
        raise HTTPException(422, "Invalid Alertmanager payload") from None
    instance = console(request)
    normalized = [item.normalized(default_target=instance.namespace) for item in payload.alerts]
    outcome = await instance.accept(normalized)
    suppressed_by_rule = outcome.pop("suppressedByRule", {})
    if metrics := getattr(request.app.state, "metrics", None):
        suppressed_rules = [rule for rule, count in suppressed_by_rule.items() for _ in range(int(count))]
        metrics.record_alerts(outcome["received"], suppressed_rules)
    return outcome
