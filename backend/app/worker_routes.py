import asyncio
from time import monotonic, time
from typing import Annotated, Any, Literal

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from app.cluster import Observation, ResourceNotFound
from app.console import (
    Lease, OBSERVATION_TOOLS, ObservationKind, append_audit, append_running_observation, lookup_thread, timeline, uid,
    upsert_thread,
)
from app.policy import ClusterPolicy, load_policy
from app.relay import MAX_DRILLDOWN_OBSERVATIONS, bounded_evidence, clean_text, internal_auth
from app.routes import console
from app.store import timestamp

router = APIRouter(prefix="/internal/worker")
Identifier = Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9-]{1,64}$")]


class LeasedTask(BaseModel):
    taskId: Identifier
    leaseToken: str = Field(min_length=32, max_length=128)


class ObserveTask(LeasedTask):
    namespace: Annotated[str, StringConstraints(pattern=r"^[a-z0-9](?:[-a-z0-9]{0,61}[a-z0-9])?$")]
    target: str = Field(min_length=1, max_length=253)
    observation: ObservationKind


class WorkerUsage(BaseModel):
    inputTokens: int = Field(ge=0, le=500_000)
    outputTokens: int = Field(ge=0, le=20_000)


class SuggestedRepair(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["scale", "increase_memory_limit", "rollback_image", "recover_redis"]
    replicas: Annotated[int, Field(strict=True, ge=1, le=20)] | None = None
    memoryMiB: Annotated[int, Field(strict=True, ge=64, le=16384)] | None = None

    def matches(self, target: str, policy: ClusterPolicy | None = None) -> bool:
        active = policy or load_policy()
        rule = active.rule_for(target)
        if rule is None or not rule.supports(self.kind):
            return False
        if (self.replicas is not None) != (self.kind == "scale"):
            return False
        if (self.memoryMiB is not None) != (self.kind == "increase_memory_limit"):
            return False
        if self.kind == "scale":
            return self.replicas is not None and rule.min_replicas < self.replicas <= rule.max_replicas
        if self.kind == "increase_memory_limit":
            return self.memoryMiB is not None and rule.min_memory_mib <= self.memoryMiB <= rule.max_memory_mib
        return True


class NormaTraceEvent(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["tool_call", "observation", "mcp_tool_call", "mcp_tool_observation", "summary"]
    tool: str | None = Field(default=None, max_length=128)
    arguments: dict[str, Any] | None = None
    output: dict | None = None
    resourceRefs: list[Identifier] | None = Field(default=None, max_length=100)
    text: str | None = Field(default=None, max_length=12_000)


class WorkerMcpCall(LeasedTask):
    model_config = ConfigDict(extra="forbid")
    serverId: Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9_-]{4,64}$")]
    toolName: Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9_.:/-]{1,128}$")]
    arguments: dict[str, Any] = Field(default_factory=dict)


class AgentProgress(LeasedTask):
    role: Literal["diagnostician", "recovery_reviewer"]
    status: Literal["running", "completed", "failed"]
    summary: str | None = Field(default=None, max_length=4_000)
    totalTokens: int = Field(default=0, strict=True, ge=0, le=1_000_000)


class AgentReport(BaseModel):
    model_config = ConfigDict(extra="forbid")
    role: Literal["diagnostician", "recovery_reviewer"]
    summary: str = Field(min_length=1, max_length=4_000)
    usage: WorkerUsage


class CompletedTask(LeasedTask):
    summary: str = Field(min_length=1, max_length=12_000)
    usage: WorkerUsage
    suggestion: SuggestedRepair | None = None
    trace: list[NormaTraceEvent] = Field(min_length=3, max_length=11)
    agentTeam: list[AgentReport] = Field(default_factory=list, max_length=2)


def _worker(request: Request) -> str:
    worker_id = request.headers.get("x-podpond-worker", "Norma-Worker")
    if len(worker_id) > 80 or not worker_id.isascii() or not worker_id.replace("-", "").isalnum():
        raise HTTPException(400, "Invalid Worker identity")
    return worker_id


def _lease(state: dict, task: LeasedTask, worker_id: str) -> tuple[Lease, dict]:
    job = state["jobs"].get(task.taskId)
    if (not job or not job.get("external") or job.get("generation") != task.leaseToken
            or job["worker_id"] != worker_id or job["expires"] <= time()):
        raise HTTPException(409, "Worker lease is no longer current")
    thread = next(item for item in state["snapshot"]["threads"] if item["id"] == task.taskId)
    lease = Lease(task.taskId, task.leaseToken, job["worker_id"], job["target"],
                  job["observation"], job["attempts"], thread["objective"])
    return lease, job


@router.post("/claim", response_model=None)
async def claim(request: Request) -> dict | Response:
    internal_auth(request, request.app.state.settings.worker_token)
    instance = console(request)
    worker_id = _worker(request)
    if instance.cluster is None or not await request.app.state.relay.online(team_scope=True):
        await instance.worker_heartbeat(worker_id, min_interval=15)
        return Response(status_code=204)
    drilldown = await request.app.state.relay.online(drilldown_scope=True)
    lease = await instance.lease(worker_id, external=True)
    if lease is None:
        await instance.worker_heartbeat(worker_id, min_interval=15)
        return Response(status_code=204)
    policy = request.app.state.settings.active_policy()
    state = await instance.store.state()
    job = state.get("jobs", {}).get(lease.thread_id, {})
    thinking_level = job.get("thinkingLevel")
    model = job.get("model")
    attachments = job.get("attachments") or []
    payload = {
        "id": lease.thread_id, "leaseToken": lease.generation, "namespace": policy.namespace,
        "target": lease.target, "objective": lease.objective, "observation": lease.observation,
    }
    if thinking_level:
        payload["thinkingLevel"] = thinking_level
    if model:
        payload["model"] = model
    if attachments:
        payload["attachments"] = [
            {
                "name": clean_text(str(item.get("name", "")), 120),
                "kind": "image" if item.get("kind") == "image" else "text",
                "size": int(item.get("size") or 0),
                **({"mimeType": clean_text(str(item["mimeType"]), 80)} if item.get("mimeType") else {}),
                "content": clean_text(str(item.get("content", "")), 1800),
            }
            for item in attachments[:4]
        ]
    if drilldown:
        if thinking_level == "none":
            payload["allowedObservations"] = [lease.observation]
        elif thinking_level == "low":
            secondary = next((k for k in ("events", "logs", "readiness") if k != lease.observation), None)
            payload["allowedObservations"] = sorted({lease.observation, *([secondary] if secondary else [])})
        else:
            payload["allowedObservations"] = sorted(OBSERVATION_TOOLS)
    relay = getattr(request.app.state, "relay", None)
    mcp_tools = relay.mcp_tools()[:8] if relay is not None and hasattr(relay, "mcp_tools") else []
    if mcp_tools:
        payload["mcpTools"] = mcp_tools
    return payload


async def _release_mcp_slot(instance, thread_id: str, generation: str) -> None:
    async with instance.store.change() as change:
        current = change.state["jobs"].get(thread_id)
        if current and current.get("generation") == generation:
            current["mcpCalling"] = max(0, int(current.get("mcpCalling", 0)) - 1)
            change.touch()


@router.post("/mcp/call")
async def worker_mcp_call(request: Request, task: WorkerMcpCall) -> dict:
    internal_auth(request, request.app.state.settings.worker_token)
    instance = console(request)
    worker_id = _worker(request)
    relay = getattr(request.app.state, "relay", None)
    if relay is None:
        raise HTTPException(503, "Model relay is unavailable")
    async with instance.store.change() as change:
        lease, job = _lease(change.state, task, worker_id)
        if not job.get("observed"):
            raise HTTPException(409, "Primary observation is required before MCP calls")
        existing = job.get("mcpCalls", [])
        in_flight = int(job.get("mcpCalling", 0))
        if len(existing) + in_flight >= 2:
            raise HTTPException(409, "Worker MCP call limit exceeded for this lease")
        job["mcpCalling"] = in_flight + 1
        change.touch()
    try:
        result = await relay.call_mcp_tool(task.serverId, task.toolName, task.arguments)
    except BaseException:
        await asyncio.shield(_release_mcp_slot(instance, lease.thread_id, lease.generation))
        raise
    safe_args = bounded_evidence(task.arguments)
    safe_output = bounded_evidence({
        "serverId": result["serverId"],
        "serverName": result["serverName"],
        "toolName": result["toolName"],
        "content": result["content"],
        "isError": result["isError"],
    })
    quota_exceeded = False
    async with instance.store.change() as change:
        _, job = _lease(change.state, task, worker_id)
        job["mcpCalling"] = max(0, int(job.get("mcpCalling", 0)) - 1)
        existing = job.setdefault("mcpCalls", [])
        if len(existing) >= 2:
            change.touch()
            quota_exceeded = True
        else:
            existing.append({
                "serverId": task.serverId,
                "toolName": task.toolName,
                "arguments": safe_args,
                "output": safe_output,
            })
            thread = lookup_thread(change.snapshot, lease.thread_id)
            if thread is not None:
                step = {
                    "id": uid("step-"),
                    "role": lease.worker_id,
                    "roleType": "worker",
                    "timestamp": timestamp(),
                    "latencyMs": result["durationMs"],
                    "tokens": 0,
                    "thinking": f"MCP 只读查询 {result['serverName']}/{task.toolName} 完成。",
                    "toolCall": {
                        "id": uid("mcp-"),
                        "name": f"mcp:{result['serverName']}:{task.toolName}",
                        "risk": "READ_ONLY",
                        "args": safe_args,
                        "output": safe_output,
                    },
                }
                upsert_thread(change, {
                    **thread,
                    "steps": [*thread["steps"], step],
                    "durationMs": thread["durationMs"] + result["durationMs"],
                }, emit=False)
                change.emit("trace.step", {"threadId": lease.thread_id, "step": step}, lease.thread_id)
            append_audit(
                change, actor=lease.worker_id, thread_id=lease.thread_id,
                tool=f"mcp:{task.serverId}:{task.toolName}",
                target=f"{instance.namespace}/{lease.target}", risk="READ_ONLY",
                decision="observed" if not result["isError"] else "unavailable",
                detail=f"Worker MCP 查询 {result['serverName']}/{task.toolName}",
                emit_thread=lease.thread_id,
            )
    if quota_exceeded:
        raise HTTPException(409, "Worker MCP call limit exceeded for this lease")
    return safe_output


@router.post("/heartbeat", status_code=204)
async def heartbeat(request: Request, task: LeasedTask) -> Response:
    internal_auth(request, request.app.state.settings.worker_token)
    instance = console(request)
    lease, _ = _lease(await instance.store.state(), task, _worker(request))
    if not await instance.renew_lease(lease, external=True):
        raise HTTPException(409, "Worker lease is no longer current")
    return Response(status_code=204)


@router.post("/observe")
async def observe(request: Request, task: ObserveTask) -> dict:
    internal_auth(request, request.app.state.settings.worker_token)
    instance = console(request)
    worker_id = _worker(request)
    if instance.cluster is None:
        raise HTTPException(503, "Cluster is unavailable")
    policy = request.app.state.settings.active_policy()
    if task.namespace != policy.namespace:
        raise HTTPException(403, "Observation namespace differs from the active policy")
    drilldown = await request.app.state.relay.online(drilldown_scope=True)
    async with instance.store.change() as change:
        lease, job = _lease(change.state, task, worker_id)
        if task.target != lease.target:
            raise HTTPException(403, "Observation differs from the leased task")
        observed_by_kind = job.get("observedByKind", {})
        if task.observation in observed_by_kind:
            return observed_by_kind[task.observation]
        if not drilldown and task.observation != lease.observation:
            raise HTTPException(403, "Observation differs from the leased task")
        if not observed_by_kind and task.observation != lease.observation:
            raise HTTPException(403, "Primary observation must be collected first")
        if len(observed_by_kind) >= MAX_DRILLDOWN_OBSERVATIONS:
            raise HTTPException(409, "Observation limit exceeded for this lease")
        if job.get("observing"):
            raise HTTPException(409, "Observation is already running")
        job["observing"] = True
        change.touch()
    started = monotonic()
    scoped_lease = Lease(
        lease.thread_id, lease.generation, lease.worker_id, lease.target,
        task.observation, lease.attempts, lease.objective,
    )
    async def _clear_observing() -> None:
        async with instance.store.change() as change:
            current = change.state["jobs"].get(lease.thread_id)
            if current and current.get("generation") == lease.generation:
                current["observing"] = False
                change.touch()

    try:
        async with asyncio.timeout(15):
            evidence = await instance.collect(scoped_lease, metric_timeout=3)
    except ResourceNotFound:
        evidence = Observation({"unavailable": f"目标在 {policy.namespace} 中不存在"}, [])
    except asyncio.CancelledError:
        await asyncio.shield(_clear_observing())
        raise
    except Exception:
        await _clear_observing()
        raise HTTPException(503, "Observation temporarily unavailable") from None
    output = bounded_evidence(evidence.output)
    elapsed = round((monotonic() - started) * 1000)
    result = {"output": output, "resourceRefs": evidence.resource_refs[:100]}
    async with instance.store.change() as change:
        _, job = _lease(change.state, task, worker_id)
        spill_meta = None
        if evidence.spill:
            await change.save_spill(evidence.spill)
            spill_meta = {
                "refId": evidence.spill["refId"], "totalLines": evidence.spill["totalLines"],
                "inlineTokens": evidence.spill["compressedTokens"], "ratio": evidence.spill["compressionRatio"],
            }
            result["spillRef"] = evidence.spill["refId"]
        observed_by_kind = job.setdefault("observedByKind", {})
        observed_by_kind[task.observation] = result
        if task.observation == lease.observation or "observed" not in job:
            job["observed"] = result
            job["spillMeta"] = spill_meta
        if evidence.metrics_profile:
            job["metricsProfile"] = evidence.metrics_profile
        job["observing"] = False
        step_id = append_running_observation(
            change, scoped_lease, output, elapsed, spill_meta, namespace=policy.namespace,
        )
        if task.observation == lease.observation or "observationStepId" not in job:
            job["observationStepId"] = step_id
    return result


@router.post("/progress", status_code=204)
async def progress(request: Request, body: AgentProgress) -> Response:
    internal_auth(request, request.app.state.settings.worker_token)
    instance = console(request)
    async with instance.store.change() as change:
        _, job = _lease(change.state, body, _worker(request))
        if not job.get("external") or not job.get("observed"):
            raise HTTPException(409, "The assigned observation is required before team execution")
        thread = lookup_thread(change.snapshot, body.taskId)
        if not thread:
            raise HTTPException(404, "Thread not found")
        rows = list(thread.get("agentTeam", []))
        member_index = next((index for index, row in enumerate(rows) if row.get("role") == body.role), None)
        if member_index is None:
            raise HTTPException(409, "This role is not part of the assigned agent team")
        member = rows[member_index]
        if body.status == member.get("status"):
            expected_summary = clean_text((body.summary or "").strip(), 4_000)
            if body.status == "running" or (
                body.status in {"completed", "failed"} and member.get("summary") == expected_summary
                and member.get("totalTokens", 0) == body.totalTokens
            ):
                return Response(status_code=204)
        if member.get("status") in {"completed", "failed"} or (
            body.status != "running" and member.get("status") != "running"
        ):
            raise HTTPException(409, "This agent role has already finished")
        if body.status != "running" and not (body.summary and body.summary.strip()):
            raise HTTPException(422, "A finished agent must provide its report")
        updated = {**member, "status": body.status}
        if body.status == "running":
            updated["startedAt"] = updated.get("startedAt") or timestamp()
        else:
            updated["finishedAt"] = timestamp()
        if body.summary is not None:
            updated["summary"] = clean_text(body.summary.strip(), 4_000)
        if body.status != "running":
            updated["totalTokens"] = body.totalTokens
        rows[member_index] = updated
        upsert_thread(change, {**thread, "agentTeam": rows})
    return Response(status_code=204)


@router.post("/complete", status_code=202)
async def complete(request: Request, task: CompletedTask) -> dict:
    internal_auth(request, request.app.state.settings.worker_token)
    instance = console(request)
    lease, job = _lease(await instance.store.state(), task, _worker(request))
    evidence = job.get("observed")
    observed_by_kind = job.get("observedByKind") or ({lease.observation: evidence} if evidence else {})
    if evidence is None:
        raise HTTPException(409, "A scoped observation is required before completion")
    expected_roles = ["diagnostician", "recovery_reviewer"]
    if [report.role for report in task.agentTeam] != expected_roles:
        raise HTTPException(422, "Both assigned SRE agent reports are required in role order")
    thread = lookup_thread(await instance.store.snapshot(), task.taskId)
    progress_rows = {member.get("role"): member for member in (thread or {}).get("agentTeam", [])}
    for report in task.agentTeam:
        progress = progress_rows.get(report.role, {})
        if (progress.get("status") != "completed"
                or clean_text(report.summary.strip(), 4_000) != progress.get("summary")):
            raise HTTPException(409, "An assigned agent report has not been durably recorded")

    recorded_mcp = list(job.get("mcpCalls", []))
    max_pairs = MAX_DRILLDOWN_OBSERVATIONS + len(recorded_mcp)
    if len(task.trace) < 3 or len(task.trace) % 2 == 0 or len(task.trace) > 2 * max_pairs + 1:
        raise HTTPException(422, "The Norma trace does not match the assigned observation sequence")
    seen_kinds: list[str] = []
    mcp_cursor = 0
    execution_trace: list[dict] = []
    merged_refs: list[str] = []
    for idx in range(0, len(task.trace) - 1, 2):
        call, observation = task.trace[idx], task.trace[idx + 1]
        if call.kind == "mcp_tool_call" or observation.kind == "mcp_tool_observation":
            if (idx == 0 or mcp_cursor >= len(recorded_mcp)
                    or call.kind != "mcp_tool_call" or observation.kind != "mcp_tool_observation"):
                raise HTTPException(422, "The Norma trace does not match the recorded MCP calls")
            expected_mcp = recorded_mcp[mcp_cursor]
            call_args = call.arguments if isinstance(call.arguments, dict) else {}
            if (call.tool != expected_mcp["toolName"]
                    or call_args.get("serverId") != expected_mcp["serverId"]
                    or call_args.get("toolName") != expected_mcp["toolName"]
                    or bounded_evidence(call_args.get("arguments") or {}) != expected_mcp["arguments"]
                    or observation.tool != expected_mcp["toolName"]
                    or observation.output != expected_mcp["output"]):
                raise HTTPException(422, "The Norma trace does not match the recorded MCP calls")
            mcp_cursor += 1
            execution_trace.extend((
                {"kind": "tool_call", "tool": f"mcp:{expected_mcp['serverId']}:{expected_mcp['toolName']}",
                 "arguments": call_args},
                {"kind": "observation", "tool": f"mcp:{expected_mcp['serverId']}:{expected_mcp['toolName']}",
                 "output": observation.output, "resourceRefs": []},
            ))
            continue
        kind = (call.arguments or {}).get("observation") if call.arguments else None
        recorded = observed_by_kind.get(kind) if kind else None
        if (
            call.kind != "tool_call" or call.tool != "observe_demo_app"
            or not kind or set(call.arguments or {}) != {"observation"}
            or kind in seen_kinds or recorded is None
            or (idx == 0 and kind != lease.observation)
            or observation.kind != "observation" or observation.tool != "observe_demo_app"
            or observation.output != recorded["output"]
            or (observation.resourceRefs or []) != (recorded["resourceRefs"] or [])
        ):
            raise HTTPException(422, "The Norma trace does not match the assigned observation and final summary")
        seen_kinds.append(kind)
        refs = observation.resourceRefs or []
        for ref in refs:
            if ref not in merged_refs:
                merged_refs.append(ref)
        execution_trace.extend((
            {"kind": "tool_call", "tool": call.tool, "arguments": call.arguments},
            {"kind": "observation", "tool": observation.tool, "output": observation.output,
             "resourceRefs": refs},
        ))
    if not seen_kinds or mcp_cursor != len(recorded_mcp):
        raise HTTPException(422, "The Norma trace does not match the recorded observations")
    summary = task.trace[-1]
    cleaned_summary = clean_text(task.summary)
    if summary.kind != "summary" or clean_text(summary.text) != cleaned_summary:
        raise HTTPException(422, "The Norma trace does not match the assigned observation and final summary")
    execution_trace.append({"kind": "summary", "text": cleaned_summary})

    result = Observation(evidence["output"], merged_refs[:100], metrics_profile=job.get("metricsProfile"))
    elapsed = max(0, round((time() - job.get("started_at", time())) * 1000))
    normalized_team = [
        {**report.model_dump(), "summary": clean_text(report.summary.strip(), 4_000)}
        for report in task.agentTeam
    ]
    if not await instance.finish(
        lease, result, elapsed, model_summary=cleaned_summary,
        tokens=task.usage.inputTokens + task.usage.outputTokens,
        execution_trace=execution_trace,
        external_agent_team=normalized_team,
    ):
        raise HTTPException(409, "Worker lease is no longer current")
    suggestion = task.suggestion
    approvals = request.app.state.approvals
    policy = request.app.state.settings.active_policy()
    if suggestion and approvals and not evidence["output"].get("unavailable") and suggestion.matches(lease.target, policy):
        try:
            async with asyncio.timeout(8):
                actor = "PodPond/" + lease.worker_id
                if suggestion.kind == "scale":
                    await approvals.propose_scale(lease.thread_id, suggestion.replicas, actor, deployment=lease.target)
                elif approvals.remediation:
                    await approvals.propose_remediation(lease.thread_id, suggestion.kind, actor,
                                                       deployment=lease.target, memory_mib=suggestion.memoryMiB)
        except Exception:
            async with instance.store.change() as change:
                timeline(change, lease.thread_id, "修复建议未能生成有效提案。请核对当前资源后重新预览。")
    return {"accepted": True}


@router.post("/retry", status_code=202)
async def retry(request: Request, task: LeasedTask) -> dict:
    internal_auth(request, request.app.state.settings.worker_token)
    instance = console(request)
    lease, _ = _lease(await instance.store.state(), task, _worker(request))
    if not await instance.retry(lease, "Norma temporarily unavailable"):
        raise HTTPException(409, "Worker lease is no longer current")
    return {"accepted": True}
