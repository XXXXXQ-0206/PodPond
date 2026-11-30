from time import time as current_time

from app.cluster import Observation
from app.main import create_app
from test_console_api import FakeCluster, OPERATOR, client_for, config

WORKER = {"Authorization": "Bearer " + "w" * 32}


def worker_headers(name: str = "Norma-Team-A") -> dict:
    return {**WORKER, "X-PodPond-Worker": name}


async def wait_for_pods(client):
    for _ in range(40):
        pods = (await client.get("console/snapshot", headers=OPERATOR)).json()["pods"]
        if pods:
            return pods
    raise AssertionError("K3s fixture did not publish its pod")


async def test_team_progress_is_lease_fenced_and_retry_resets_child_status(tmp_path, monkeypatch):
    import app.console as console_module

    clock = [current_time()]
    monkeypatch.setattr(console_module, "time", lambda: clock[0])
    settings = config(tmp_path, worker_token="w" * 32, model_relay_token="m" * 32)
    app = create_app(settings, cluster_override=FakeCluster())
    async with client_for(app) as client:
        await wait_for_pods(client)
        inventory = (await client.get("tools", headers=OPERATOR)).json()
        delegation = next(item for item in inventory["tools"] if item["id"] == "delegate_sre_team")
        assert delegation["state"] == "available"
        assert delegation["source"] == "router" and delegation["risk"] == "dispatch"

        created = await client.post("router/tasks", headers=OPERATOR,
                                    json={"objectives": ["核对 order-api 发布状态"]})
        thread_id = created.json()["threadIds"][0]
        instance = app.state.console
        first = await instance.lease("Norma-Team-A", external=True)
        assert first and first.thread_id == thread_id
        path = "internal/worker/progress"
        lease = {"taskId": thread_id, "leaseToken": first.generation}
        snapshot = (await client.get(f"threads/{thread_id}", headers=OPERATOR)).json()
        assert [(member["id"], member["status"]) for member in snapshot["agentTeam"]] == [
            ("norma-worker", "running"), ("diagnostician", "queued"), ("recovery_reviewer", "queued"),
        ]

        first_progress = {
            **lease, "role": "diagnostician", "status": "running",
        }
        assert (await client.post(path, headers=worker_headers("Other"), json=first_progress)).status_code == 409
        assert (await client.post(path, headers=worker_headers(), json=first_progress)).status_code == 409
        assert (await client.post("internal/worker/observe", headers=worker_headers(), json={
            **lease, "namespace": "demo-app", "target": "order-api", "observation": "readiness",
        })).status_code == 200
        assert (await client.post(path, headers=worker_headers(), json=first_progress)).status_code == 204
        partial = {
            **first_progress, "status": "completed", "summary": "检测到就绪副本正常。", "totalTokens": 12,
        }
        assert (await client.post(path, headers=worker_headers(), json=partial)).status_code == 204
        assert (await client.post("internal/worker/retry", headers=worker_headers(), json=lease)).status_code == 202

        retried = (await client.get(f"threads/{thread_id}", headers=OPERATOR)).json()
        assert retried["status"] == "queued"
        assert [(member["id"], member["status"]) for member in retried["agentTeam"]] == [
            ("norma-worker", "queued"), ("diagnostician", "queued"), ("recovery_reviewer", "queued"),
        ]
        assert await instance.lease("Norma-Team-B", external=True) is None
        clock[0] += 1.05
        second = await instance.lease("Norma-Team-B", external=True)
        assert second and second.thread_id == thread_id
        current_lease = {"taskId": thread_id, "leaseToken": second.generation}
        assert (await client.post(path, headers=worker_headers("Norma-Team-A"), json=first_progress)).status_code == 409
        observation = await client.post("internal/worker/observe", headers=worker_headers("Norma-Team-B"), json={
            **current_lease, "namespace": "demo-app", "target": "order-api", "observation": "readiness",
        })
        assert observation.status_code == 200
        evidence = observation.json()

        diagnostician = {
            **current_lease, "role": "diagnostician", "status": "running",
        }
        reviewer = {
            **current_lease, "role": "recovery_reviewer", "status": "running",
        }
        assert (await client.post(path, headers=worker_headers("Norma-Team-B"), json=diagnostician)).status_code == 204
        assert (await client.post(path, headers=worker_headers("Norma-Team-B"), json=reviewer)).status_code == 204
        diagnosis = {
            **diagnostician, "status": "completed", "summary": "现象诊断结果。", "totalTokens": 18,
        }
        recovery = {
            **reviewer, "status": "completed", "summary": "恢复方案复核结果。", "totalTokens": 22,
        }
        assert (await client.post(path, headers=worker_headers("Norma-Team-B"), json=diagnosis)).status_code == 204
        assert (await client.post(path, headers=worker_headers("Norma-Team-B"), json=recovery)).status_code == 204
        assert (await client.post(path, headers=worker_headers("Norma-Team-B"), json=diagnosis)).status_code == 204

        reports = [
            {"role": "diagnostician", "summary": diagnosis["summary"], "usage": {"inputTokens": 11, "outputTokens": 7}},
            {"role": "recovery_reviewer", "summary": recovery["summary"], "usage": {"inputTokens": 13, "outputTokens": 9}},
        ]
        base = {
            **current_lease,
            "summary": "Router 已综合诊断与恢复复核意见。",
            "usage": {"inputTokens": 30, "outputTokens": 15},
            "trace": [
                {"kind": "tool_call", "tool": "observe_demo_app", "arguments": {"observation": "readiness"}},
                {"kind": "observation", "tool": "observe_demo_app", "output": evidence["output"],
                 "resourceRefs": evidence["resourceRefs"]},
                {"kind": "summary", "text": "Router 已综合诊断与恢复复核意见。"},
            ],
            "agentTeam": reports,
        }
        wrong_order = {**base, "agentTeam": reports[::-1]}
        assert (await client.post("internal/worker/complete", headers=worker_headers("Norma-Team-B"),
                                  json=wrong_order)).status_code == 422
        changed_report = {**base, "agentTeam": [reports[0], {**reports[1], "summary": "篡改"}]}
        assert (await client.post("internal/worker/complete", headers=worker_headers("Norma-Team-B"),
                                  json=changed_report)).status_code == 409
        finished = await client.post("internal/worker/complete", headers=worker_headers("Norma-Team-B"),
                                     json=base)
        assert finished.status_code == 202
        thread = (await client.get(f"threads/{thread_id}", headers=OPERATOR)).json()
        assert thread["status"] == "resolved"
        assert [member["status"] for member in thread["agentTeam"]] == ["completed"] * 3
        assert [member["id"] for member in thread["agentTeam"]] == [
            "norma-worker", "diagnostician", "recovery_reviewer",
        ]
        assert thread["agentTeam"][1]["totalTokens"] == 18
        assert thread["agentTeam"][2]["totalTokens"] == 22
        assert "现象诊断结果" in thread["postMortem"] and "恢复方案复核结果" in thread["postMortem"]
        assert (await client.post(path, headers=worker_headers("Norma-Team-B"),
                                  json=diagnosis)).status_code == 409


async def test_complete_allows_empty_resource_refs_and_consistently_redacted_summary(tmp_path):
    class EmptyRefsCluster(FakeCluster):
        async def observe(self, target, kind):
            return Observation({"pods": [], "namespace": "demo-app"}, [])

    cluster = EmptyRefsCluster()
    settings = config(tmp_path, worker_token="w" * 32, model_relay_token="m" * 32)
    app = create_app(settings, cluster_override=cluster)
    async with client_for(app) as client:
        await wait_for_pods(client)
        created = await client.post("router/tasks", headers=OPERATOR,
                                    json={"objectives": ["核对 order-api 就绪状态"]})
        thread_id = created.json()["threadIds"][0]
        lease = await app.state.console.lease("Norma-Empty-Refs", external=True)
        assert lease and lease.thread_id == thread_id
        body = {"taskId": thread_id, "leaseToken": lease.generation}
        obs = await client.post("internal/worker/observe", headers=worker_headers("Norma-Empty-Refs"),
                                json={**body, "namespace": "demo-app", "target": "order-api", "observation": "readiness"})
        assert obs.status_code == 200
        evidence = obs.json()
        assert evidence["resourceRefs"] == []
        for role in ("diagnostician", "recovery_reviewer"):
            assert (await client.post("internal/worker/progress", headers=worker_headers("Norma-Empty-Refs"),
                                      json={**body, "role": role, "status": "running"})).status_code == 204
            assert (await client.post("internal/worker/progress", headers=worker_headers("Norma-Empty-Refs"),
                                      json={**body, "role": role, "status": "completed", "summary": f"{role} done", "totalTokens": 5})).status_code == 204
        raw_summary = "服务异常，日志出现 token=secret_value_should_redact 导致的鉴权失败。"
        payload = {
            **body,
            "summary": raw_summary,
            "usage": {"inputTokens": 10, "outputTokens": 5},
            "agentTeam": [
                {"role": "diagnostician", "summary": "diagnostician done", "usage": {"inputTokens": 3, "outputTokens": 2}},
                {"role": "recovery_reviewer", "summary": "recovery_reviewer done", "usage": {"inputTokens": 3, "outputTokens": 2}},
            ],
            "trace": [
                {"kind": "tool_call", "tool": "observe_demo_app", "arguments": {"observation": "readiness"}},
                {"kind": "observation", "tool": "observe_demo_app", "output": evidence["output"], "resourceRefs": []},
                {"kind": "summary", "text": raw_summary},
            ],
        }
        tampered = {**payload, "trace": [payload["trace"][0], payload["trace"][1], {"kind": "summary", "text": "tampered"}]}
        assert (await client.post("internal/worker/complete", headers=worker_headers("Norma-Empty-Refs"),
                                  json=tampered)).status_code == 422
        assert (await client.post("internal/worker/complete", headers=worker_headers("Norma-Empty-Refs"),
                                  json=payload)).status_code == 202
        thread = (await client.get(f"threads/{thread_id}", headers=OPERATOR)).json()
        assert thread["status"] == "resolved"
        assert "secret_value_should_redact" not in thread["postMortem"]
        assert "[redacted]" in thread["postMortem"]


async def test_tool_inventory_includes_agent_core_read_write_and_sandbox_tools(tmp_path):
    settings = config(tmp_path, worker_token="w" * 32, model_relay_token="m" * 32)
    app = create_app(settings, cluster_override=FakeCluster())
    async with client_for(app) as client:
        inventory = (await client.get("tools", headers=OPERATOR)).json()
        by_id = {item["id"]: item for item in inventory["tools"]}
        for expected in (
            "read_file", "write_file", "edit_file", "list_directory", "search_files",
            "read_k8s_manifest", "preview_dry_run_diff", "read_incident_memory",
            "write_postmortem_note", "run_sandbox_command",
        ):
            assert expected in by_id
        assert by_id["read_file"]["source"] == "workspace" and by_id["read_file"]["risk"] == "read"
        assert by_id["write_file"]["risk"] == "guarded"
        assert by_id["run_sandbox_command"]["source"] == "terminal" and by_id["run_sandbox_command"]["risk"] == "approval"
