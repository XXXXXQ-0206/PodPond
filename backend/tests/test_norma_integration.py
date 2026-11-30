"""Exercise the actual Go Worker binary against a loopback control plane."""

import asyncio
import json
import os
import socket
from collections import Counter
from pathlib import Path
from time import perf_counter

import httpx
import pytest
import uvicorn

from app.actions import ScaleActionExecutor
from app.cluster import ClusterSnapshot, Observation
from app.main import create_app
from app.relay import DRILLDOWN_SCOPE_VERSION, TEAM_ROLES, TEAM_SCOPE_VERSION, TEAM_TOOL
from test_actions import FakeScaleAdapter
from test_console_api import FakeCluster, OPERATOR, WEBHOOK, alert, config

WORKER_TOKEN = "w" * 32
MODEL_TOKEN = "m" * 32
OBSERVE_TOOL = "observe_demo_app"
SUMMARY = "order-api 当前有 1 个就绪副本，诊断和恢复复核均已完成。"
ROLE_REPORTS = {
    "diagnostician": "现有副本正常就绪。",
    "recovery_reviewer": "恢复验证应检查目标副本的就绪状态。",
}
DELEGATIONS = [
    {"agent_type": "diagnostician", "prompt": "检查服务就绪证据。"},
    {"agent_type": "recovery_reviewer", "prompt": "检查扩容后的健康验证条件。"},
]
SCOPED_RELAY = {**OPERATOR, "X-PodPond-Relay-Scope": TEAM_SCOPE_VERSION}


class RecordingCluster(FakeCluster):
    def __init__(self):
        self.calls: list[tuple[str, str]] = []

    async def observe(self, target: str, kind: str):
        self.calls.append((target, kind))
        return await super().observe(target, kind)


def read_evidence(content: str) -> None:
    evidence = json.loads(content)
    assert evidence["output"]["pods"][0]["ready"] == "1/1"
    assert evidence["resourceRefs"] == [FakeCluster.pod["name"]]


def tool_call(identifier: str, name: str, arguments: dict) -> dict:
    return {"id": identifier, "type": "function", "function": {
        "name": name, "arguments": json.dumps(arguments, ensure_ascii=False),
    }}


def estimate_tokens(payload: object, minimum: int) -> int:
    encoded = json.dumps(payload, ensure_ascii=False)
    return max(minimum, len(encoded) // 4)


def completion(job: dict, *, suggest_scale: bool, meter_tokens: bool = False) -> tuple[str, dict]:
    request = job["request"]
    tools = request.get("tools", [])
    messages = request["messages"]
    message = {"role": "assistant"}
    if tools:
        assert [tool["function"]["name"] for tool in tools] == [OBSERVE_TOOL, TEAM_TOOL]
        observation = tools[0]["function"]["parameters"]["properties"]["observation"]
        assert observation["enum"] == ["readiness"]
        delegates = tools[1]["function"]["parameters"]["properties"]["delegations"]["items"]["properties"]
        assert delegates["agent_type"]["enum"] == list(TEAM_ROLES)
        tool_results = [entry for entry in messages if entry["role"] == "tool"]
        if not tool_results:
            phase = "observe"
            message["tool_calls"] = [tool_call("call-readiness", OBSERVE_TOOL, {"observation": "readiness"})]
        else:
            assert tool_results[0]["tool_call_id"] == "call-readiness"
            read_evidence(tool_results[0]["content"])
            if len(tool_results) == 1:
                phase = "delegate"
                message["tool_calls"] = [tool_call("call-team", TEAM_TOOL, {"delegations": DELEGATIONS})]
            else:
                phase = "summary"
                assert len(tool_results) == 2 and tool_results[1]["tool_call_id"] == "call-team"
                assert json.loads(tool_results[1]["content"])["delegations"] == [
                    {"agent_type": role, "result": ROLE_REPORTS[role]} for role in TEAM_ROLES
                ]
                message["content"] = json.dumps({
                    "summary": SUMMARY, "suggestion": {"kind": "scale", "replicas": 2},
                }, ensure_ascii=False) if suggest_scale else SUMMARY
        usage = (
            {"prompt_tokens": estimate_tokens(request, 48), "completion_tokens": estimate_tokens(message, 16)}
            if meter_tokens
            else {"prompt_tokens": 30, "completion_tokens": 6}
        )
    else:
        system = " ".join(entry["content"] for entry in messages if entry["role"] == "system")
        phase = "diagnostician" if "diagnostician" in system else "recovery_reviewer"
        assert "diagnostician" in system or "recovery reviewer" in system
        (user_prompt,) = [entry["content"] for entry in messages if entry["role"] == "user"]
        assert f"Task from the lead: {next(item['prompt'] for item in DELEGATIONS if item['agent_type'] == phase)}" in user_prompt
        read_evidence(user_prompt.rsplit("\n", 1)[1])
        message["content"] = ROLE_REPORTS[phase]
        usage = (
            {"prompt_tokens": estimate_tokens(request, 48), "completion_tokens": estimate_tokens(message, 16)}
            if meter_tokens
            else {"prompt_tokens": 11, "completion_tokens": 7}
        )
    reason = "tool_calls" if "tool_calls" in message else "stop"
    return phase, {
        "leaseToken": job["leaseToken"],
        "response": {
            "choices": [{"message": message, "finish_reason": reason}],
            "usage": usage,
        },
    }


@pytest.mark.parametrize(("entrypoint", "suggest_scale"), [
    ("alertmanager", False), ("alertmanager", True), ("router", False),
], ids=["alert-diagnosis", "alert-approval", "router-message"])
async def test_norma_worker_consumes_relay_and_persists_scoped_evidence(tmp_path, entrypoint, suggest_scale):
    configured_binary = os.getenv("PODPOND_TEST_NORMA_BINARY")
    if not configured_binary:
        pytest.skip("Set PODPOND_TEST_NORMA_BINARY to exercise the built Go Worker")
    worker_binary = Path(configured_binary).resolve(strict=True)
    await run_worker_case(tmp_path, worker_binary, entrypoint=entrypoint, suggest_scale=suggest_scale)


async def run_worker_case(tmp_path, worker_binary, *, entrypoint, suggest_scale, alert_mix=False, meter_tokens=False):
    if alert_mix and (entrypoint != "alertmanager" or not suggest_scale):
        raise ValueError("The benchmark mix requires the alert and approval flow")
    cluster = RecordingCluster()
    scale = FakeScaleAdapter() if suggest_scale else None
    settings = config(tmp_path, worker_token=WORKER_TOKEN, model_relay_token=MODEL_TOKEN)
    app = create_app(settings, cluster_override=cluster, approvals_override=scale)
    server = uvicorn.Server(uvicorn.Config(
        app,
        log_level="error", ws="none", loop="asyncio", proxy_headers=False,
    ))
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        origin = f"http://127.0.0.1:{listener.getsockname()[1]}"
        serving = asyncio.create_task(server.serve(sockets=[listener]))
        worker = None
        try:
            async with asyncio.timeout(10):
                while not server.started:
                    await asyncio.sleep(0.01)
            async with httpx.AsyncClient(base_url=origin + "/api/v1/", timeout=5, trust_env=False) as client:
                if entrypoint == "router":
                    async with asyncio.timeout(5):
                        while True:
                            snapshot = await client.get("console/snapshot", headers=OPERATOR)
                            snapshot.raise_for_status()
                            if snapshot.json()["pods"]:
                                break
                            await asyncio.sleep(0.05)
                    received_at = perf_counter()
                    received = await client.post("router/tasks", headers=OPERATOR, json={
                        "message": "帮我检查 order-api 的就绪状态。",
                    })
                else:
                    candidate = alert()
                    watch = {**candidate, "labels": {**candidate["labels"], "alertname": "Watchdog"}}
                    incoming = [candidate]
                    if alert_mix:
                        incoming.extend([candidate] * 24 + [alert(namespace="monitoring")] * 24 + [watch] * 15)
                    received_at = perf_counter()
                    received = await client.post("webhooks/alertmanager", headers=WEBHOOK, json={"alerts": incoming})
                admitted_at = perf_counter()
                assert received.status_code == 202, received.text
                (thread_id,) = received.json()["threadIds"]
                if alert_mix:
                    assert received.json()["received"] == 64 and received.json()["suppressed"] == 63
                    snapshot = (await client.get("console/snapshot", headers=OPERATOR)).json()
                    assert snapshot["rawAlertCount"] == 64 and snapshot["suppressedCount"] == 63
                    assert Counter(row["rule"] for row in snapshot["suppressedAlerts"]) == {
                        "duplicate": 24, "namespace_scope": 24, "monitoring_noise": 15,
                    }
                assert (await client.post("relay/claim", headers=SCOPED_RELAY)).status_code == 204
                worker_env = {
                    **{key: os.environ[key] for key in ("SYSTEMROOT", "TEMP", "TMP") if key in os.environ},
                    "PODPOND_CONTROL_API_URL": origin,
                    "PODPOND_MODEL_RELAY_URL": origin + "/api/v1/relay/v1",
                    "PODPOND_WORKER_TOKEN": WORKER_TOKEN,
                    "PODPOND_MODEL_RELAY_TOKEN": MODEL_TOKEN,
                    "PODPOND_WORKER_HEALTH_ADDR": "127.0.0.1:0",
                }
                worker = await asyncio.create_subprocess_exec(
                    str(worker_binary), env=worker_env, cwd=tmp_path,
                    stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT,
                )
                relay_phases: list[str] = []
                observed_step_id = None
                async with asyncio.timeout(20):
                    while True:
                        if worker.returncode is not None:
                            output, _ = await worker.communicate()
                            pytest.fail(f"Go Worker exited ({worker.returncode}): {output.decode(errors='replace')}")
                        claimed = await client.post("relay/claim", headers=SCOPED_RELAY)
                        if claimed.status_code != 204:
                            assert claimed.status_code == 200, claimed.text
                            job = claimed.json()
                            phase, result = completion(job, suggest_scale=suggest_scale, meter_tokens=meter_tokens)
                            assert phase not in relay_phases
                            if phase == "delegate":
                                running = (await client.get(f"threads/{thread_id}", headers=OPERATOR)).json()
                                assert running["status"] == "running" and running["postMortem"] is None
                                (live_step,) = running["steps"]
                                observed_step_id = live_step["id"]
                                assert live_step["toolCall"]["name"] == "list_pod_readiness"
                                journal = await app.state.console.store.events_after(0, thread_id)
                                assert [e["payload"]["step"]["id"] for e in journal if e["type"] == "trace.step"] == [observed_step_id]
                            if phase in TEAM_ROLES and not any(role in relay_phases for role in TEAM_ROLES):
                                running = (await client.get(f"threads/{thread_id}", headers=OPERATOR)).json()
                                assert [member["status"] for member in running["agentTeam"]] == ["running"] * 3
                            completed = await client.post(
                                f"relay/{job['id']}/complete", headers=SCOPED_RELAY, json=result,
                            )
                            assert completed.status_code == 204, completed.text
                            relay_phases.append(phase)
                        read = await client.get(f"threads/{thread_id}", headers=OPERATOR)
                        read.raise_for_status()
                        thread = read.json()
                        if thread["status"] == ("pending_approval" if suggest_scale else "resolved"):
                            break
                        await asyncio.sleep(0.05)
                diagnosed_at = perf_counter()
                assert relay_phases[:2] == ["observe", "delegate"]
                assert set(relay_phases[2:4]) == set(TEAM_ROLES) and relay_phases[4:] == ["summary"]
                assert cluster.calls == [("order-api", "readiness")]
                lead, *children = thread["agentTeam"]
                assert lead["role"] == "lead" and lead["status"] == "completed" and lead["summary"] == SUMMARY
                if meter_tokens:
                    assert [(member["role"], member["status"], member["summary"])
                            for member in children] == [(role, "completed", ROLE_REPORTS[role]) for role in TEAM_ROLES]
                    assert all(member["totalTokens"] > 0 for member in children)
                else:
                    assert [(member["role"], member["status"], member["summary"], member["totalTokens"])
                            for member in children] == [(role, "completed", ROLE_REPORTS[role], 18) for role in TEAM_ROLES]
                assert thread["resourceRefs"] == [FakeCluster.pod["name"]]
                assert len(thread["steps"]) == 2 and thread["steps"][0]["id"] == observed_step_id
                assert [event["kind"] for event in thread["steps"][1]["executionTrace"]] == [
                    "tool_call", "observation", "summary",
                ]
                assert thread["steps"][0]["toolCall"]["output"] == {"pods": [FakeCluster.pod]}
                if meter_tokens:
                    assert thread["totalTokens"] > sum(member["totalTokens"] for member in children)
                else:
                    assert thread["totalTokens"] == 144
                assert SUMMARY in thread["postMortem"]
                assert all(report in thread["postMortem"] for report in ROLE_REPORTS.values())
                if scale is None:
                    assert thread["pendingApproval"] is None
                else:
                    proposal = thread["pendingApproval"]
                    assert proposal["resolutionType"] == "scale" and scale.dry_runs == 1
                    executor = ScaleActionExecutor(app.state.console.store, scale)
                    assert not await executor.run_one() and scale.applies == 0
                    approval_started = perf_counter()
                    approval = await client.post(f"threads/{thread_id}/approve", headers=OPERATOR,
                                                 json={"proposalId": proposal["id"]})
                    assert approval.status_code == 202
                    assert await executor.run_one() and scale.applies == 1
                    finished = (await client.get(f"threads/{thread_id}", headers=OPERATOR)).json()
                    assert finished["status"] == "resolved" and "健康复查通过" in finished["postMortem"]
                    verified_at = perf_counter()
                if alert_mix:
                    return {
                        "admissionMs": round((admitted_at - received_at) * 1000, 2),
                        "proposalMs": round((diagnosed_at - received_at) * 1000, 2),
                        "approvalToVerificationMs": round((verified_at - approval_started) * 1000, 2),
                        "alertToVerificationMs": round((verified_at - received_at) * 1000, 2),
                        "received": received.json()["received"],
                        "filtered": received.json()["suppressed"],
                        "diagnostics": len(cluster.calls),
                        "tokens": thread["totalTokens"],
                    }
        finally:
            if worker is not None and worker.returncode is None:
                worker.terminate()
                await asyncio.wait_for(worker.communicate(), timeout=5)
            server.should_exit = True
            await asyncio.wait_for(serving, timeout=10)


class DrilldownCascadeCluster(RecordingCluster):
    redis_pod = {
        "name": "redis-store-0", "namespace": "demo-app", "deployment": "redis-store",
        "ready": "0/1", "status": "CrashLoopBackOff", "restarts": 3,
        "age": "2m", "image": "redis:7", "cpu": "—", "memory": "—", "node": "test",
    }
    unhealthy_order_pod = {**FakeCluster.pod, "ready": "0/1", "status": "CrashLoopBackOff"}

    async def snapshot(self):
        return ClusterSnapshot([self.unhealthy_order_pod, self.redis_pod], [])

    async def tool_targets(self):
        return ["order-api", "redis-store"]

    async def observe(self, target: str, kind: str):
        self.calls.append((target, kind))
        if target == "redis-store":
            if kind == "logs":
                obs = await super(RecordingCluster, self).observe(target, kind)
                if obs.spill:
                    obs.spill["refId"] = f"spill-redis-{len(self.calls)}"
                return obs
            return Observation({"pods": [self.redis_pod]}, [self.redis_pod["name"]])
        if kind == "readiness":
            return Observation({"pods": [self.unhealthy_order_pod]}, [self.unhealthy_order_pod["name"]])
        obs = await super(RecordingCluster, self).observe(target, kind)
        if obs.spill:
            obs.spill["refId"] = f"spill-{target}-{len(self.calls)}"
        return obs


def drilldown_completion(job: dict) -> tuple[str, dict]:
    request = job["request"]
    tools = request.get("tools", [])
    messages = request["messages"]
    message = {"role": "assistant"}
    target_is_order = any("Assigned resource: demo-app/order-api" in str(entry.get("content", "")) for entry in messages)
    if tools:
        assert [tool["function"]["name"] for tool in tools] == [OBSERVE_TOOL, TEAM_TOOL]
        obs_enum = tools[0]["function"]["parameters"]["properties"]["observation"]["enum"]
        assert "readiness" in obs_enum and "logs" in obs_enum
        tool_results = [entry for entry in messages if entry["role"] == "tool"]
        if not tool_results:
            phase = "observe-1"
            message["tool_calls"] = [tool_call("call-readiness", OBSERVE_TOOL, {"observation": "readiness"})]
        elif target_is_order and len(tool_results) == 1:
            phase = "observe-2"
            message["tool_calls"] = [tool_call("call-logs", OBSERVE_TOOL, {"observation": "logs"})]
        elif (target_is_order and len(tool_results) == 2) or (not target_is_order and len(tool_results) == 1):
            phase = "delegate"
            message["tool_calls"] = [tool_call("call-team", TEAM_TOOL, {"delegations": DELEGATIONS})]
        else:
            phase = "summary"
            message["content"] = SUMMARY
        usage = {"prompt_tokens": 30, "completion_tokens": 6}
    else:
        system = " ".join(entry["content"] for entry in messages if entry["role"] == "system")
        phase = "diagnostician" if "diagnostician" in system else "recovery_reviewer"
        message["content"] = ROLE_REPORTS[phase]
        usage = {"prompt_tokens": 11, "completion_tokens": 7}
    reason = "tool_calls" if "tool_calls" in message else "stop"
    return phase, {
        "leaseToken": job["leaseToken"],
        "response": {
            "choices": [{"message": message, "finish_reason": reason}],
            "usage": usage,
        },
    }


async def test_norma_worker_v4_drilldown_cascade_and_turn_summary(tmp_path):
    configured_binary = os.getenv("PODPOND_TEST_NORMA_BINARY")
    if not configured_binary:
        pytest.skip("Set PODPOND_TEST_NORMA_BINARY to exercise the built Go Worker")
    worker_binary = Path(configured_binary).resolve(strict=True)
    cluster = DrilldownCascadeCluster()
    settings = config(tmp_path, worker_token=WORKER_TOKEN, model_relay_token=MODEL_TOKEN)
    app = create_app(settings, cluster_override=cluster)
    server = uvicorn.Server(uvicorn.Config(
        app,
        log_level="error", ws="none", loop="asyncio", proxy_headers=False,
    ))
    v4_relay = {**OPERATOR, "X-PodPond-Relay-Scope": DRILLDOWN_SCOPE_VERSION}
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        origin = f"http://127.0.0.1:{listener.getsockname()[1]}"
        serving = asyncio.create_task(server.serve(sockets=[listener]))
        worker = None
        try:
            async with asyncio.timeout(10):
                while not server.started:
                    await asyncio.sleep(0.01)
            async with httpx.AsyncClient(base_url=origin + "/api/v1/", timeout=5, trust_env=False) as client:
                async with asyncio.timeout(5):
                    while True:
                        snap = (await client.get("console/snapshot", headers=OPERATOR)).json()
                        if len(snap["pods"]) == 2:
                            break
                        await asyncio.sleep(0.05)
                assert (await client.post("relay/claim", headers=v4_relay)).status_code == 204
                received = await client.post("router/tasks", headers=OPERATOR, json={
                    "message": "同时检查 order-api 和 redis-store 的就绪状态",
                })
                assert received.status_code == 202, received.text
                thread_ids = received.json()["threadIds"]
                assert len(thread_ids) == 2
                worker_env = {
                    **{key: os.environ[key] for key in ("SYSTEMROOT", "TEMP", "TMP") if key in os.environ},
                    "PODPOND_CONTROL_API_URL": origin,
                    "PODPOND_MODEL_RELAY_URL": origin + "/api/v1/relay/v1",
                    "PODPOND_WORKER_TOKEN": WORKER_TOKEN,
                    "PODPOND_MODEL_RELAY_TOKEN": MODEL_TOKEN,
                    "PODPOND_WORKER_HEALTH_ADDR": "127.0.0.1:0",
                }
                worker = await asyncio.create_subprocess_exec(
                    str(worker_binary), env=worker_env, cwd=tmp_path,
                    stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT,
                )
                async with asyncio.timeout(25):
                    while True:
                        if worker.returncode is not None:
                            output, _ = await worker.communicate()
                            pytest.fail(f"Go Worker exited ({worker.returncode}): {output.decode(errors='replace')}")
                        claimed = await client.post("relay/claim", headers=v4_relay)
                        if claimed.status_code != 204:
                            assert claimed.status_code == 200, claimed.text
                            job = claimed.json()
                            _, result = drilldown_completion(job)
                            completed = await client.post(
                                f"relay/{job['id']}/complete", headers=v4_relay, json=result,
                            )
                            assert completed.status_code == 204, completed.text
                        snap = (await client.get("console/snapshot", headers=OPERATOR)).json()
                        threads_by_id = {row["id"]: row for row in snap["threads"] if row["id"] in thread_ids}
                        if len(threads_by_id) == 2 and all(t["status"] == "resolved" for t in threads_by_id.values()):
                            break
                        await asyncio.sleep(0.05)
                assert ("order-api", "readiness") in cluster.calls
                assert ("order-api", "logs") in cluster.calls
                assert ("redis-store", "readiness") in cluster.calls
                order_thread = next(t for t in threads_by_id.values() if t["target"] == "order-api")
                assert "级联依赖提示" in (order_thread.get("postMortem") or "")
                assert "redis-store" in (order_thread.get("routerResult") or "")
                assert len(order_thread["steps"]) >= 3
                turn_id = order_thread["routerTurnThreadId"]
                assert any(item.get("id") == f"turn-summary:{turn_id}" for item in snap["routerTimeline"])
                journal = await app.state.console.store.events_after(0, order_thread["id"])
                assert any(e["type"] == "trace.delta" for e in journal)
        finally:
            if worker is not None and worker.returncode is None:
                worker.terminate()
                await asyncio.wait_for(worker.communicate(), timeout=5)
            server.should_exit = True
            await asyncio.wait_for(serving, timeout=10)
