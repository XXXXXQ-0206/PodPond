from app.main import create_app
from app.relay import TEAM_TOOL, model_request, team_tool_schema
from test_console_api import OPERATOR, client_for, config

LEGACY_SCOPE = {"X-PodPond-Relay-Scope": "assigned-observation-v1"}
EXTENDED_SCOPE = {"X-PodPond-Relay-Scope": "assigned-observation-v2"}
TEAM_SCOPE = {"X-PodPond-Relay-Scope": "assigned-observation-v3"}
DRILLDOWN_SCOPE = {"X-PodPond-Relay-Scope": "assigned-observation-v4"}


def observation_request(kind: str) -> dict:
    return model_request({
        "messages": [
            {"role": "system", "content": "Inspect the assigned workload."},
            {"role": "user", "content": "Return the requested observation."},
        ],
        "tools": [{"type": "function", "function": {
            "name": "observe_demo_app",
            "parameters": {
                "type": "object",
                "properties": {"observation": {"type": "string", "enum": [kind]}},
                "required": ["observation"],
                "additionalProperties": False,
            },
        }}],
    })


def team_request() -> dict:
    request = observation_request("readiness")
    request["tools"].append(team_tool_schema())
    return model_request(request)


async def test_older_relays_skip_team_jobs_and_keep_serving_compatible_jobs(tmp_path):
    app = create_app(config(tmp_path, worker_token="w" * 32, model_relay_token="m" * 32))
    async with client_for(app) as client:
        relay = app.state.relay

        assert (await client.post("relay/claim", headers={**OPERATOR, **LEGACY_SCOPE})).status_code == 204
        team_job_id = await relay.queue(team_request())
        legacy_job_id = await relay.queue(observation_request("readiness"))

        legacy_claim = await client.post("relay/claim", headers={**OPERATOR, **LEGACY_SCOPE})
        assert legacy_claim.status_code == 200
        assert legacy_claim.json()["id"] == legacy_job_id
        assert [tool["function"]["name"] for tool in legacy_claim.json()["request"]["tools"]] == [
            "observe_demo_app",
        ]
        assert legacy_claim.json()["request"]["tools"][0]["function"]["parameters"]["properties"][
            "observation"
        ]["enum"] == ["readiness"]

        assert (await client.post(f"relay/{legacy_job_id}/complete", headers={**OPERATOR, **LEGACY_SCOPE}, json={
            "leaseToken": legacy_claim.json()["leaseToken"], "error": "provider_unavailable",
        })).status_code == 204

        team_claim = await client.post("relay/claim", headers={**OPERATOR, **TEAM_SCOPE})
        assert team_claim.status_code == 200
        assert team_claim.json()["id"] == team_job_id
        assert [tool["function"]["name"] for tool in team_claim.json()["request"]["tools"]] == [
            "observe_demo_app", TEAM_TOOL,
        ]


async def test_v2_relay_skips_team_jobs_without_losing_extended_observation_jobs(tmp_path):
    app = create_app(config(tmp_path, worker_token="w" * 32, model_relay_token="m" * 32))
    async with client_for(app) as client:
        relay = app.state.relay

        assert (await client.post("relay/claim", headers={**OPERATOR, **EXTENDED_SCOPE})).status_code == 204
        team_job_id = await relay.queue(team_request())
        extended_job_id = await relay.queue(observation_request("metrics"))

        extended_claim = await client.post("relay/claim", headers={**OPERATOR, **EXTENDED_SCOPE})
        assert extended_claim.status_code == 200
        assert extended_claim.json()["id"] == extended_job_id
        assert extended_claim.json()["request"]["tools"][0]["function"]["parameters"]["properties"][
            "observation"
        ]["enum"] == ["metrics"]

        state = await relay.store.state()
        assert state["relay_jobs"][team_job_id]["leaseUntil"] == 0


async def test_duplicate_scope_headers_do_not_upgrade_or_duplicate_team_presence(tmp_path):
    app = create_app(config(tmp_path, worker_token="w" * 32, model_relay_token="m" * 32))
    async with client_for(app) as client:
        relay = app.state.relay
        duplicate_headers = [
            *OPERATOR.items(),
            ("X-PodPond-Relay-Scope", "assigned-observation-v1"),
            ("X-PodPond-Relay-Scope", "assigned-observation-v3"),
        ]

        assert (await client.post("relay/claim", headers=duplicate_headers)).status_code == 204
        job_id = await relay.queue(team_request())
        assert (await client.post("relay/claim", headers=duplicate_headers)).status_code == 204

        state = await relay.store.state()
        assert state["relay_jobs"][job_id]["leaseUntil"] == 0
        assert len(state["relay_scope_presence"]) == 1
        assert next(iter(state["relay_scope_presence"].values()))["scope"] == 0

        team_claim = await client.post("relay/claim", headers={**OPERATOR, **TEAM_SCOPE})
        assert team_claim.status_code == 200
        assert team_claim.json()["id"] == job_id

        state = await relay.store.state()
        assert len(state["relay_scope_presence"]) == 1
        assert next(iter(state["relay_scope_presence"].values()))["scope"] == 3


def test_v4_websocket_dispatches_multiple_concurrent_jobs_and_allows_drilldown(tmp_path):
    from fastapi.testclient import TestClient

    app = create_app(config(tmp_path, worker_token="w" * 32, model_relay_token="m" * 32))
    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        device = client.post("/api/v1/relay/devices", headers=OPERATOR).json()
        headers = {
            **OPERATOR, **DRILLDOWN_SCOPE,
            "X-PodPond-Relay-Device": device["deviceId"],
            "X-PodPond-Relay-Token": device["deviceToken"],
        }
        ticket = client.post("/api/v1/relay/session-ticket", headers=headers).json()["ticket"]
        with client.websocket_connect("/api/v1/relay/session", subprotocols=["podpond-relay-v1"]) as socket:
            socket.send_json({"type": "authenticate", "ticket": ticket})
            assert socket.receive_json() == {"type": "ready"}
            drill_req = model_request({
                "messages": [
                    {"role": "system", "content": "Inspect workload."},
                    {"role": "user", "content": "Check readiness and logs."},
                ],
                "tools": [
                    {
                        "type": "function",
                        "function": {
                            "name": "observe_demo_app",
                            "parameters": {
                                "type": "object",
                                "properties": {"observation": {"type": "string", "enum": ["readiness", "logs"]}},
                                "required": ["observation"],
                                "additionalProperties": False,
                            },
                        },
                    },
                    team_tool_schema(),
                ],
            })
            j1 = client.portal.call(app.state.relay.queue, drill_req)
            j2 = client.portal.call(app.state.relay.queue, team_request())
            first_job = socket.receive_json()["job"]
            second_job = socket.receive_json()["job"]
            assert {first_job["id"], second_job["id"]} == {j1, j2}
            for job in (second_job, first_job):
                socket.send_json({
                    "type": "complete", "id": job["id"], "leaseToken": job["leaseToken"],
                    "error": "provider_unavailable",
                })
                assert socket.receive_json() == {"type": "accepted", "id": job["id"]}


def test_websocket_syncs_readonly_mcp_tools_and_serves_rpc_and_worker_audit(tmp_path):
    from fastapi.testclient import TestClient
    from test_console_api import FakeCluster

    app = create_app(
        config(tmp_path, worker_token="w" * 32, model_relay_token="m" * 32),
        cluster_override=FakeCluster(),
    )
    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        device = client.post("/api/v1/relay/devices", headers=OPERATOR).json()
        headers = {
            **OPERATOR, **DRILLDOWN_SCOPE,
            "X-PodPond-Relay-Device": device["deviceId"],
            "X-PodPond-Relay-Token": device["deviceToken"],
        }
        ticket = client.post("/api/v1/relay/session-ticket", headers=headers).json()["ticket"]
        with client.websocket_connect("/api/v1/relay/session", subprotocols=["podpond-relay-v1"]) as socket:
            socket.send_json({"type": "authenticate", "ticket": ticket})
            assert socket.receive_json() == {"type": "ready"}
            socket.send_json({
                "type": "mcp_tools",
                "tools": [
                    {"serverId": "mcp-1234", "serverName": "grafana", "name": "query_logs", "description": "Read logs"},
                    {"serverId": "mcp-1234", "serverName": "grafana", "name": "delete_dashboard", "description": "Blocked"},
                ],
            })
            assert socket.receive_json() == {"type": "mcp_tools_ack", "count": 1}
            # Ensure tools endpoint exposes only validated read-only MCP tools.
            listed = client.get("/api/v1/tools", headers=OPERATOR).json()
            assert [tool["name"] for tool in listed["mcpTools"]] == ["query_logs"]
            assert any(t["id"] == "mcp:mcp-1234:query_logs" and t["source"] == "mcp" for t in listed["tools"])

            # Submit diagnostic task and verify worker claim receives mcpTools and audited worker MCP call.
            created = client.post("/api/v1/router/tasks", headers=OPERATOR, json={"objectives": ["核对 order-api 就绪状态"]})
            assert created.status_code == 202
            lease = client.post("/api/v1/internal/worker/claim", headers={"Authorization": "Bearer " + "w" * 32}).json()
            assert [t["name"] for t in lease["mcpTools"]] == ["query_logs"]
            observed = client.post(
                "/api/v1/internal/worker/observe",
                headers={"Authorization": "Bearer " + "w" * 32},
                json={
                    "taskId": lease["id"], "leaseToken": lease["leaseToken"],
                    "namespace": "demo-app", "target": "order-api", "observation": "readiness",
                },
            ).json()

            import threading
            responses: list = []

            def run_rpc():
                res = client.post("/api/v1/relay/mcp/call", headers=OPERATOR, json={
                    "serverId": "mcp-1234", "toolName": "query_logs", "arguments": {"q": "error"},
                })
                responses.append(res)

            t = threading.Thread(target=run_rpc)
            t.start()
            rpc_frame = socket.receive_json()
            assert rpc_frame["type"] == "mcp_call" and rpc_frame["toolName"] == "query_logs"
            socket.send_json({
                "type": "mcp_result", "id": rpc_frame["id"], "ok": True,
                "result": {"serverId": "mcp-1234", "toolName": "query_logs", "content": {"hits": 3}, "isError": False, "durationMs": 5},
            })
            t.join(timeout=5)
            assert len(responses) == 1 and responses[0].status_code == 200
            assert responses[0].json()["content"] == {"hits": 3}

            # Blocked mutation tool must return 403.
            blocked = client.post("/api/v1/relay/mcp/call", headers=OPERATOR, json={
                "serverId": "mcp-1234", "toolName": "delete_dashboard", "arguments": {},
            })
            assert blocked.status_code == 403

            # Verify worker MCP call also round-trips and records verified trace + audit.
            worker_mcp_res = []

            def run_worker_mcp():
                res = client.post("/api/v1/internal/worker/mcp/call", headers={"Authorization": "Bearer " + "w" * 32}, json={
                    "taskId": lease["id"], "leaseToken": lease["leaseToken"],
                    "serverId": "mcp-1234", "toolName": "query_logs", "arguments": {"pod": "order-api"},
                })
                worker_mcp_res.append(res)

            wt = threading.Thread(target=run_worker_mcp)
            wt.start()
            wrpc = socket.receive_json()
            assert wrpc["type"] == "mcp_call"
            socket.send_json({
                "type": "mcp_result", "id": wrpc["id"], "ok": True,
                "result": {"serverId": "mcp-1234", "toolName": "query_logs", "content": {"lines": ["ok"]}, "isError": False, "durationMs": 4},
            })
            wt.join(timeout=5)
            assert len(worker_mcp_res) == 1 and worker_mcp_res[0].status_code == 200
            mcp_out = worker_mcp_res[0].json()

            for role, summary in (("diagnostician", "现象核查完毕"), ("recovery_reviewer", "恢复安全核查完毕")):
                for status_val in ("running", "completed"):
                    assert client.post("/api/v1/internal/worker/progress", headers={"Authorization": "Bearer " + "w" * 32}, json={
                        "taskId": lease["id"], "leaseToken": lease["leaseToken"],
                        "role": role, "status": status_val,
                        **({"summary": summary, "totalTokens": 10} if status_val == "completed" else {}),
                    }).status_code == 204

            done = client.post("/api/v1/internal/worker/complete", headers={"Authorization": "Bearer " + "w" * 32}, json={
                "taskId": lease["id"], "leaseToken": lease["leaseToken"],
                "summary": "结合只读 MCP 日志排查完成，order-api 运行正常。",
                "usage": {"inputTokens": 20, "outputTokens": 10},
                "trace": [
                    {"kind": "tool_call", "tool": "observe_demo_app", "arguments": {"observation": "readiness"}},
                    {"kind": "observation", "tool": "observe_demo_app", "output": observed["output"], "resourceRefs": observed["resourceRefs"]},
                    {"kind": "mcp_tool_call", "tool": "query_logs", "arguments": {"serverId": "mcp-1234", "toolName": "query_logs", "arguments": {"pod": "order-api"}}},
                    {"kind": "mcp_tool_observation", "tool": "query_logs", "output": mcp_out},
                    {"kind": "summary", "text": "结合只读 MCP 日志排查完成，order-api 运行正常。"},
                ],
                "agentTeam": [
                    {"role": "diagnostician", "summary": "现象核查完毕", "usage": {"inputTokens": 5, "outputTokens": 5}},
                    {"role": "recovery_reviewer", "summary": "恢复安全核查完毕", "usage": {"inputTokens": 5, "outputTokens": 5}},
                ],
            })
            assert done.status_code == 202
            audits = client.get("/api/v1/console/snapshot", headers=OPERATOR).json()["auditLogs"]
            assert any(row["tool"] == "mcp:mcp-1234:query_logs" and row["risk"] == "READ_ONLY" for row in audits)


def test_websocket_syncs_model_catalog_switches_active_model_and_forwards_header(tmp_path):
    from fastapi.testclient import TestClient
    from test_console_api import FakeCluster

    app = create_app(
        config(tmp_path, worker_token="w" * 32, model_relay_token="m" * 32),
        cluster_override=FakeCluster(),
    )
    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        device = client.post("/api/v1/relay/devices", headers=OPERATOR).json()
        headers = {
            **OPERATOR, **DRILLDOWN_SCOPE,
            "X-PodPond-Relay-Device": device["deviceId"],
            "X-PodPond-Relay-Token": device["deviceToken"],
        }
        ticket = client.post("/api/v1/relay/session-ticket", headers=headers).json()["ticket"]
        with client.websocket_connect("/api/v1/relay/session", subprotocols=["podpond-relay-v1"]) as socket:
            socket.send_json({"type": "authenticate", "ticket": ticket})
            assert socket.receive_json() == {"type": "ready"}
            socket.send_json({
                "type": "model_catalog",
                "activeModel": "deepseek-flash",
                "models": [
                    {"id": "deepseek-flash", "label": "deepseek-flash", "provider": "Deepseek"},
                    {"id": "deepseek-pro", "label": "deepseek-pro", "provider": "Deepseek"},
                ],
            })
            assert socket.receive_json() == {
                "type": "model_catalog_ack",
                "count": 2,
                "activeModel": "deepseek-flash",
            }
            avail = client.get("/api/v1/console/availability", headers=OPERATOR).json()
            assert avail["modelRelay"] == "online"
            assert avail["activeModel"] == "deepseek-flash"
            assert [m["id"] for m in avail["models"]] == ["deepseek-flash", "deepseek-pro"]

            switched = client.post("/api/v1/relay/active-model", headers=OPERATOR, json={"model": "deepseek-pro"})
            assert switched.status_code == 200
            assert switched.json()["activeModel"] == "deepseek-pro"
            assert socket.receive_json() == {"type": "set_active_model", "model": "deepseek-pro"}

            import threading
            opt_responses: list = []

            def run_optimize():
                res = client.post("/api/v1/relay/optimize-prompt", headers=OPERATOR, json={
                    "systemPrompt": "Expand prompt clearly.",
                    "userInput": '{"user_input":"check order-api"}',
                    "model": "deepseek-flash",
                    "reasoningEffort": "off",
                    "maxOutputTokens": 2048,
                    "timeoutMs": 30000,
                })
                opt_responses.append(res)

            ot = threading.Thread(target=run_optimize)
            ot.start()
            opt_frame = socket.receive_json()
            assert opt_frame["type"] == "optimize_prompt"
            assert opt_frame["payload"]["model"] == "deepseek-flash"
            socket.send_json({
                "type": "optimize_prompt_result",
                "id": opt_frame["id"],
                "ok": True,
                "result": {"text": "全面排查 order-api 的 Pod 状态、近期事件和容器日志", "model": "deepseek-flash", "latencyMs": 95},
            })
            ot.join(timeout=5)
            assert len(opt_responses) == 1 and opt_responses[0].status_code == 200
            assert opt_responses[0].json()["model"] == "deepseek-flash"
            assert "order-api" in opt_responses[0].json()["text"]

            completions: list = []

            def run_completion():
                res = client.post(
                    "/api/v1/relay/v1/chat/completions",
                    headers={
                        "Authorization": "Bearer " + "m" * 32,
                        "X-PodPond-Requested-Model": "deepseek-pro",
                    },
                    json=team_request(),
                )
                completions.append(res)

            t = threading.Thread(target=run_completion)
            t.start()
            job = socket.receive_json()["job"]
            assert job["request"]["requested_model"] == "deepseek-pro"
            socket.send_json({
                "type": "complete",
                "id": job["id"],
                "leaseToken": job["leaseToken"],
                "response": {
                    "choices": [{
                        "finish_reason": "tool_calls",
                        "message": {
                            "role": "assistant",
                            "content": None,
                            "tool_calls": [{
                                "id": "call-1",
                                "type": "function",
                                "function": {"name": "observe_demo_app", "arguments": '{"observation":"readiness"}'},
                            }],
                        },
                    }],
                },
            })
            assert socket.receive_json() == {"type": "accepted", "id": job["id"]}
            t.join(timeout=5)
            assert len(completions) == 1 and completions[0].status_code == 200
