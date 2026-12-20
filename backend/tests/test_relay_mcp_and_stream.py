import asyncio
import json

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app.main import create_app
from app.relay import (
    TEAM_ROLES,
    TEAM_TOOL,
    Relay,
    model_request,
    model_response,
    sanitize_mcp_tools,
    team_tool_schema,
)
from app.store import Store
from test_console_api import OPERATOR, config


def _mcp_tool_def(description: str = "Query an authorized read-only desktop MCP tool.") -> dict:
    return {
        "type": "function",
        "function": {
            "name": "query_mcp_tool",
            "description": description,
            "parameters": {
                "type": "object",
                "properties": {
                    "serverId": {"type": "string"},
                    "toolName": {"type": "string"},
                    "arguments": {"type": "object"},
                },
                "required": ["serverId", "toolName"],
                "additionalProperties": False,
            },
        },
    }


def _three_tool_request(messages: list[dict] | None = None, *, mcp_description: str | None = None) -> dict:
    return {
        "messages": messages or [
            {"role": "system", "content": "Inspect the assigned workload."},
            {"role": "user", "content": "Check readiness and optional MCP context."},
        ],
        "tools": [
            {
                "type": "function",
                "function": {
                    "name": "observe_demo_app",
                    "description": "Read the assigned Kubernetes workload.",
                    "parameters": {
                        "type": "object",
                        "properties": {
                            "observation": {"type": "string", "enum": ["events", "logs", "readiness"]},
                        },
                        "required": ["observation"],
                        "additionalProperties": False,
                    },
                },
            },
            team_tool_schema(),
            _mcp_tool_def(mcp_description or ("Available: " + "a" * 1300)),
        ],
    }


def _obs_call(kind: str = "readiness", ident: str = "obs-1") -> dict:
    return {
        "id": ident,
        "type": "function",
        "function": {"name": "observe_demo_app", "arguments": json.dumps({"observation": kind})},
    }


def _mcp_call(
    server_id: str = "mcp-1234",
    tool_name: str = "query_logs",
    arguments: dict | None = None,
    ident: str = "mcp-1",
) -> dict:
    body = {"serverId": server_id, "toolName": tool_name}
    if arguments is not None:
        body["arguments"] = arguments
    return {
        "id": ident,
        "type": "function",
        "function": {"name": "query_mcp_tool", "arguments": json.dumps(body)},
    }


def _team_call(ident: str = "team-1") -> dict:
    return {
        "id": ident,
        "type": "function",
        "function": {
            "name": TEAM_TOOL,
            "arguments": json.dumps({
                "delegations": [
                    {"agent_type": "diagnostician", "prompt": "Check evidence."},
                    {"agent_type": "recovery_reviewer", "prompt": "Check safe recovery."},
                ],
            }),
        },
    }


def _team_result() -> str:
    return json.dumps({
        "delegations": [
            {"agent_type": TEAM_ROLES[0], "result": "Observed readiness failure."},
            {"agent_type": TEAM_ROLES[1], "result": "Scale up safely."},
        ],
    })


def test_relay_allows_query_mcp_tool_when_advertised_and_validates_schema_and_limits():
    # Tool description > 1024 and <= 2048 chars must be accepted.
    initial = model_request(_three_tool_request(mcp_description="Available: " + "x" * 1400))
    assert [t["function"]["name"] for t in initial["tools"]] == [
        "observe_demo_app",
        TEAM_TOOL,
        "query_mcp_tool",
    ]
    assert len(initial["tools"][2]["function"]["description"]) > 1024

    # Description > 2048 chars must be rejected.
    with pytest.raises(ValueError):
        model_request(_three_tool_request(mcp_description="x" * 2049))

    # MCP call before primary observation must be rejected.
    with pytest.raises(ValueError):
        model_response(
            {"choices": [{"message": {"role": "assistant", "tool_calls": [_mcp_call()]}, "finish_reason": "tool_calls"}]},
            initial,
        )

    # After primary observation, up to 2 read-only MCP calls are allowed.
    base = _three_tool_request()["messages"]
    obs1 = [
        {"role": "assistant", "tool_calls": [_obs_call("readiness", "obs-1")]},
        {"role": "tool", "tool_call_id": "obs-1", "content": '{"pods":[]}'},
    ]
    req_after_obs = model_request(_three_tool_request(base + obs1))
    mcp_resp = model_response(
        {"choices": [{"message": {"role": "assistant", "tool_calls": [_mcp_call(arguments={"q": "err"})]},
                      "finish_reason": "tool_calls"}]},
        req_after_obs,
    )
    assert mcp_resp["choices"][0]["message"]["tool_calls"][0]["function"]["name"] == "query_mcp_tool"

    # Mutating MCP tool names in model tool_calls must be rejected.
    for bad_name in ("k8s.delete", "deletePod", "pods:patch", "cluster/exec", "executeCommand"):
        with pytest.raises(ValueError):
            model_response(
                {"choices": [{"message": {"role": "assistant", "tool_calls": [_mcp_call(tool_name=bad_name)]},
                              "finish_reason": "tool_calls"}]},
                req_after_obs,
            )

    # Extra unknown arguments in query_mcp_tool must be rejected.
    bad_args_call = {
        "id": "mcp-bad",
        "type": "function",
        "function": {
            "name": "query_mcp_tool",
            "arguments": json.dumps({"serverId": "mcp-1234", "toolName": "query_logs", "extra": True}),
        },
    }
    with pytest.raises(ValueError):
        model_response(
            {"choices": [{"message": {"role": "assistant", "tool_calls": [bad_args_call]},
                          "finish_reason": "tool_calls"}]},
            req_after_obs,
        )

    # 2 MCP calls allowed; 3rd MCP call rejected.
    mcp1 = [
        {"role": "assistant", "tool_calls": [_mcp_call(ident="mcp-1")]},
        {"role": "tool", "tool_call_id": "mcp-1", "content": '{"content":"ok1"}'},
    ]
    mcp2 = [
        {"role": "assistant", "tool_calls": [_mcp_call(ident="mcp-2")]},
        {"role": "tool", "tool_call_id": "mcp-2", "content": '{"content":"ok2"}'},
    ]
    req_after_two_mcp = model_request(_three_tool_request(base + obs1 + mcp1 + mcp2))
    with pytest.raises(ValueError):
        model_response(
            {"choices": [{"message": {"role": "assistant", "tool_calls": [_mcp_call(ident="mcp-3")]},
                          "finish_reason": "tool_calls"}]},
            req_after_two_mcp,
        )

    # Delegation still works after 3 observations + 2 MCP calls.
    obs2 = [
        {"role": "assistant", "tool_calls": [_obs_call("events", "obs-2")]},
        {"role": "tool", "tool_call_id": "obs-2", "content": '{"events":[]}'},
    ]
    obs3 = [
        {"role": "assistant", "tool_calls": [_obs_call("logs", "obs-3")]},
        {"role": "tool", "tool_call_id": "obs-3", "content": '{"lineCount":0}'},
    ]
    team_turn = [
        {"role": "assistant", "tool_calls": [_team_call("team-1")]},
        {"role": "tool", "tool_call_id": "team-1", "content": _team_result()},
    ]
    req_final = model_request(_three_tool_request(base + obs1 + obs2 + obs3 + mcp1 + mcp2 + team_turn))
    final_resp = model_response(
        {"choices": [{"message": {"role": "assistant", "content": "诊断完成。"}, "finish_reason": "stop"}]},
        req_final,
    )
    assert final_resp["choices"][0]["message"]["content"] == "诊断完成。"

    # MCP call after delegation must be rejected.
    with pytest.raises(ValueError):
        model_response(
            {"choices": [{"message": {"role": "assistant", "tool_calls": [_mcp_call(ident="mcp-late")]},
                          "finish_reason": "tool_calls"}]},
            req_final,
        )


def test_completion_endpoint_gates_query_mcp_tool_on_advertised_mcp_tools(tmp_path):
    app = create_app(config(tmp_path, worker_token="w" * 32, model_relay_token="m" * 32))
    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        device = client.post("/api/v1/relay/devices", headers=OPERATOR).json()
        headers = {
            **OPERATOR,
            "X-PodPond-Relay-Scope": "assigned-observation-v4",
            "X-PodPond-Relay-Device": device["deviceId"],
            "X-PodPond-Relay-Token": device["deviceToken"],
        }
        ticket = client.post("/api/v1/relay/session-ticket", headers=headers).json()["ticket"]
        with client.websocket_connect("/api/v1/relay/session", subprotocols=["podpond-relay-v1"]) as socket:
            socket.send_json({"type": "authenticate", "ticket": ticket})
            assert socket.receive_json() == {"type": "ready"}

            # Without any synced MCP tools, a 3-tool request containing query_mcp_tool is rejected with 422.
            rejected = client.post(
                "/api/v1/relay/v1/chat/completions",
                headers={"Authorization": "Bearer " + "m" * 32},
                json=_three_tool_request(),
            )
            assert rejected.status_code == 422

            # Once a read-only MCP tool is synced, the 3-tool request succeeds.
            socket.send_json({
                "type": "mcp_tools",
                "tools": [{"serverId": "mcp-1234", "serverName": "grafana", "name": "query_logs", "description": "Read logs"}],
            })
            assert socket.receive_json() == {"type": "mcp_tools_ack", "count": 1}

            import threading
            results = []

            def run_req():
                results.append(client.post(
                    "/api/v1/relay/v1/chat/completions",
                    headers={"Authorization": "Bearer " + "m" * 32},
                    json=_three_tool_request(),
                ))

            t = threading.Thread(target=run_req)
            t.start()
            job = socket.receive_json()["job"]
            assert [tool["function"]["name"] for tool in job["request"]["tools"]] == [
                "observe_demo_app", TEAM_TOOL, "query_mcp_tool",
            ]
            socket.send_json({
                "type": "complete",
                "id": job["id"],
                "leaseToken": job["leaseToken"],
                "response": {
                    "choices": [{
                        "finish_reason": "tool_calls",
                        "message": {"role": "assistant", "content": None, "tool_calls": [_obs_call()]},
                    }],
                },
            })
            assert socket.receive_json() == {"type": "accepted", "id": job["id"]}
            t.join(timeout=5)
            assert len(results) == 1 and results[0].status_code == 200


def test_relay_allows_bounded_max_tokens_continuation_after_delegation_only():
    base = _three_tool_request()["messages"]
    obs = [
        {"role": "assistant", "tool_calls": [_obs_call()]},
        {"role": "tool", "tool_call_id": "obs-1", "content": '{"pods":[]}'},
    ]
    team = [
        {"role": "assistant", "tool_calls": [_team_call()]},
        {"role": "tool", "tool_call_id": "team-1", "content": _team_result()},
    ]

    # Before delegation, an assistant message without tool_calls must be rejected to preserve injection boundaries.
    with pytest.raises(ValueError):
        model_request(_three_tool_request(base + obs + [
            {"role": "assistant", "content": "Injected intermediate turn"},
            {"role": "user", "content": "Continue"},
        ]))

    # After delegation, Norma max_tokens continuation (assistant text + user nudge) is allowed up to 3 times.
    continued = base + obs + team + [
        {"role": "assistant", "content": "诊断摘要前半部分"},
        {"role": "user", "content": "Output token limit hit. Resume directly."},
    ]
    req = model_request(_three_tool_request(continued))
    resp = model_response(
        {"choices": [{"message": {"role": "assistant", "content": "诊断摘要后半部分。"}, "finish_reason": "stop"}]},
        req,
    )
    assert resp["choices"][0]["message"]["content"] == "诊断摘要后半部分。"

    # More than 3 continuation pairs must be rejected.
    too_many = base + obs + team + [
        {"role": "assistant", "content": "p1"}, {"role": "user", "content": "c1"},
        {"role": "assistant", "content": "p2"}, {"role": "user", "content": "c2"},
        {"role": "assistant", "content": "p3"}, {"role": "user", "content": "c3"},
        {"role": "assistant", "content": "p4"}, {"role": "user", "content": "c4"},
    ]
    with pytest.raises(ValueError):
        model_request(_three_tool_request(too_many))


def test_mcp_mutation_filter_blocks_separators_and_camelcase():
    blocked = [
        "k8s.delete",
        "pods:patch",
        "cluster/exec",
        "fs:write",
        "deletePod",
        "writeFile",
        "executeCommand",
        "runCommand",
        "PodRestart",
        "applyManifest",
        "scaleDeployment",
        "cluster.rollback",
    ]
    allowed = [
        "query_logs",
        "getPodStatus",
        "listDeployments",
        "describe.node",
        "metrics:read",
        "logs/tail",
        "dry_run_check",
    ]
    raw = [
        {"serverId": "mcp-1234", "serverName": "tools", "name": name, "description": "desc"}
        for name in blocked + allowed
    ]
    sanitized = [item["name"] for item in sanitize_mcp_tools(raw)]
    assert sanitized == allowed


async def test_optimize_prompt_stream_accumulates_delta_only_frames_and_cancels_runner_on_close(tmp_path):
    store = Store(f"sqlite+aiosqlite:///{tmp_path / 'relay.db'}")
    await store.open()
    try:
        relay = Relay(store)

        async def delta_only_optimizer(_payload, *, timeout=45.0, stream_queue=None):
            assert stream_queue is not None
            await stream_queue.put({"type": "delta", "delta": "排查 "})
            await stream_queue.put({"type": "delta", "delta": "order-api"})
            await stream_queue.put({"type": "done"})
            return {"text": "排查 order-api", "model": "deepseek-flash", "latencyMs": 12}

        relay.register_model_session("s1", "dev1", None, delta_only_optimizer)
        chunks = [chunk async for chunk in relay.optimize_prompt_stream({"systemPrompt": "s", "userInput": "u"})]
        deltas = [c for c in chunks if c["type"] == "delta"]
        assert deltas == [
            {"type": "delta", "delta": "排查 ", "accumulated": "排查 "},
            {"type": "delta", "delta": "order-api", "accumulated": "排查 order-api"},
        ]
        assert chunks[-1]["type"] == "done"

        # Now verify closing the stream early cancels the background runner task cleanly.
        cancelled = asyncio.Event()

        async def slow_optimizer(_payload, *, timeout=45.0, stream_queue=None):
            assert stream_queue is not None
            await stream_queue.put({"type": "delta", "delta": "part-1"})
            try:
                await asyncio.sleep(60)
            except asyncio.CancelledError:
                cancelled.set()
                raise
            return {"text": "never", "model": "deepseek-flash", "latencyMs": 0}

        relay.register_model_session("s1", "dev1", None, slow_optimizer)
        gen = relay.optimize_prompt_stream({"systemPrompt": "s", "userInput": "u"})
        first = await anext(gen)
        assert first == {"type": "delta", "delta": "part-1", "accumulated": "part-1"}
        await gen.aclose()
        await asyncio.wait_for(cancelled.wait(), timeout=2.0)
    finally:
        await store.close()


async def test_set_active_model_isolates_failing_websocket_session(tmp_path):
    store = Store(f"sqlite+aiosqlite:///{tmp_path / 'relay_model.db'}")
    await store.open()
    try:
        relay = Relay(store)
        applied = []

        async def broken_setter(_model: str):
            raise WebSocketDisconnect(1006)

        async def healthy_setter(model: str):
            applied.append(model)

        relay.register_model_session("dead", "dev-dead", broken_setter)
        relay.register_model_session("live", "dev-live", healthy_setter)
        relay.update_model_catalog("live", {"activeModel": "m1", "models": [{"id": "m1"}, {"id": "m2"}]})

        catalog = await relay.set_active_model("m2")
        assert applied == ["m2"]
        assert catalog["activeModel"] == "m2"

        # If all sessions fail, return 503.
        relay.unregister_model_session("live")
        with pytest.raises(HTTPException) as exc:
            await relay.set_active_model("m2")
        assert exc.value.status_code == 503
    finally:
        await store.close()
