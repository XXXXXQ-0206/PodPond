import asyncio
import json

import httpx
import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app.main import create_app
from app.auth import Operator, require_operator
from app.relay import MAX_TEAM_PROMPT_CHARS, TEAM_ROLES, TEAM_TOOL, model_request, model_response, team_tool_schema
from test_console_api import FakeCluster, OPERATOR, client_for, config

WORKER = {"Authorization": "Bearer " + "w" * 32}
MODEL = {"Authorization": "Bearer " + "m" * 32}
SCOPED = {"X-PodPond-Relay-Scope": "assigned-observation-v1"}
EXTENDED_SCOPED = {"X-PodPond-Relay-Scope": "assigned-observation-v2"}
TEAM_SCOPED = {"X-PodPond-Relay-Scope": "assigned-observation-v3"}


def scoped_request() -> dict:
    return {
        "messages": [{"role": "system", "content": "Diagnose readiness"},
                     {"role": "user", "content": "Review evidence"}],
        "tools": [{"type": "function", "function": {
            "name": "observe_demo_app", "parameters": {
                "type": "object", "properties": {"observation": {"type": "string", "enum": ["readiness"]}},
                "required": ["observation"], "additionalProperties": False,
            },
        }}],
    }


def team_scoped_request(messages=None) -> dict:
    return {**scoped_request(), "messages": messages or scoped_request()["messages"],
            "tools": [*scoped_request()["tools"], team_tool_schema()]}


def observation_enum(request: dict) -> list:
    return request["tools"][0]["function"]["parameters"]["properties"]["observation"]["enum"]


def observation_call(kind: str, ident: str = "observe") -> dict:
    return {"id": ident, "type": "function", "function": {
        "name": "observe_demo_app", "arguments": json.dumps({"observation": kind}),
    }}


def observed_turn(kind: str, ident: str = "observe") -> list[dict]:
    return [{"role": "assistant", "tool_calls": [observation_call(kind, ident)]},
            {"role": "tool", "tool_call_id": ident, "content": "{}"}]


def delegation_call(delegations=None, ident="team") -> dict:
    return {"id": ident, "type": "function", "function": {
        "name": TEAM_TOOL,
        "arguments": json.dumps({"delegations": delegations or [
            {"agent_type": "diagnostician", "prompt": "Check the observed workload evidence."},
            {"agent_type": "recovery_reviewer", "prompt": "Review safe recovery options from the evidence."},
        ]}),
    }}


def team_result() -> str:
    return json.dumps({"delegations": [
        {"agent_type": TEAM_ROLES[0], "result": "The assigned workload is healthy."},
        {"agent_type": TEAM_ROLES[1], "result": "No change is required."},
    ]})


def completion(tool_call: dict, content=None) -> dict:
    return {"choices": [{
        "message": {"role": "assistant", "content": content, "tool_calls": [tool_call]},
        "finish_reason": "tool_calls",
    }]}


def test_v3_relay_requires_observation_then_fixed_team_and_paired_results():
    request = team_scoped_request()
    initial = model_request(request)
    assert [tool["function"]["name"] for tool in initial["tools"]] == ["observe_demo_app", TEAM_TOOL]

    call = observation_call("readiness")
    with pytest.raises(ValueError):
        model_response(completion(delegation_call()), initial)
    observation = model_response(completion(call), initial)
    observation_call_result = observation["choices"][0]["message"]["tool_calls"][0]
    assert observation_call_result["function"]["name"] == "observe_demo_app"
    assert json.loads(observation_call_result["function"]["arguments"]) == {"observation": "readiness"}

    observed_messages = request["messages"] + [
        {"role": "assistant", "tool_calls": [call]},
        {"role": "tool", "tool_call_id": call["id"], "content": '{"ready":"1/1"}'},
    ]
    after_observation = model_request(team_scoped_request(observed_messages))
    delegate = delegation_call()
    delegated = model_response(completion(delegate), after_observation)
    assert delegated["choices"][0]["message"]["tool_calls"][0]["function"]["name"] == TEAM_TOOL

    delegated_messages = observed_messages + [
        {"role": "assistant", "tool_calls": [delegate]},
        {"role": "tool", "tool_call_id": delegate["id"], "content": team_result()},
    ]
    final_request = model_request(team_scoped_request(delegated_messages))
    final = model_response({"choices": [{"message": {"role": "assistant", "content": "诊断与复核均已完成。"},
                                          "finish_reason": "stop"}]}, final_request)
    assert final["choices"][0]["message"]["content"] == "诊断与复核均已完成。"


def test_v3_relay_rejects_missing_duplicate_or_unpaired_team_work():
    base = scoped_request()["messages"]
    observation = observed_turn("readiness")
    delegate = delegation_call()
    cases = [
        base + [{"role": "assistant", "tool_calls": [delegate]}],
        base + observation + observed_turn("readiness", "repeat"),
        base + observation + [{"role": "assistant", "tool_calls": [delegate]}],
        base + observation + [{"role": "assistant", "tool_calls": [delegate]},
                              {"role": "tool", "tool_call_id": "wrong-id", "content": team_result()}],
    ]
    for messages in cases:
        with pytest.raises(ValueError):
            model_request(team_scoped_request(messages))

    malformed = [
        [{"agent_type": "diagnostician", "prompt": "ok"}],
        [{"agent_type": "diagnostician", "prompt": "ok"}, {"agent_type": "diagnostician", "prompt": "duplicate"}],
        [{"agent_type": "recovery_reviewer", "prompt": "swapped"}, {"agent_type": "diagnostician", "prompt": "swapped"}],
        [{"agent_type": "diagnostician", "prompt": "x" * (MAX_TEAM_PROMPT_CHARS + 1)}, {"agent_type": "recovery_reviewer", "prompt": "ok"}],
    ]
    for delegations in malformed:
        with pytest.raises(ValueError):
            model_request(team_scoped_request(base + observation + [
                {"role": "assistant", "tool_calls": [delegation_call(delegations)]},
                {"role": "tool", "tool_call_id": "team", "content": team_result()},
            ]))

    invalid_results = ["", "{}", json.dumps({"delegations": [{"agent_type": TEAM_ROLES[0], "result": "ok"}]}),
                       json.dumps({"delegations": [{"agent_type": TEAM_ROLES[0], "result": "ok"},
                                                     {"agent_type": TEAM_ROLES[1], "result": ""}]})]
    for result in invalid_results:
        with pytest.raises(ValueError):
            model_request(team_scoped_request(base + observation + [
                {"role": "assistant", "tool_calls": [delegate]},
                {"role": "tool", "tool_call_id": delegate["id"], "content": result},
            ]))

    after_observation = model_request(team_scoped_request(base + observation))
    bounded_long = delegation_call([
        {"agent_type": "diagnostician", "prompt": "d" * 2200},
        {"agent_type": "recovery_reviewer", "prompt": "r" * 2200},
    ])
    assert model_response(completion(bounded_long), after_observation)["choices"][0]["message"]["tool_calls"][0]["function"]["name"] == TEAM_TOOL
    with pytest.raises(ValueError):
        model_response({"choices": [{"message": {"role": "assistant", "content": "Skipped the team"},
                                      "finish_reason": "stop"}]}, after_observation)


@pytest.mark.parametrize("scope_header,eligible", [(SCOPED, False), (EXTENDED_SCOPED, False), (TEAM_SCOPED, True)])
async def test_v3_relay_jobs_are_only_leased_to_matching_scope_version(tmp_path, scope_header, eligible):
    app = create_app(config(tmp_path, worker_token="w" * 32, model_relay_token="m" * 32))
    async with client_for(app) as client:
        await client.post("relay/claim", headers={**OPERATOR, **scope_header})
        job_id = await app.state.relay.queue(model_request(team_scoped_request()))
        claim = await client.post("relay/claim", headers={**OPERATOR, **scope_header})
        if not eligible:
            assert claim.status_code == 204
            state = await app.state.relay.store.state()
            assert state["relay_jobs"][job_id]["leaseUntil"] == 0
        else:
            assert claim.status_code == 200
            assert claim.json()["id"] == job_id


async def test_norma_worker_requires_a_team_capable_relay(tmp_path):
    app = create_app(config(tmp_path, worker_token="w" * 32, model_relay_token="m" * 32))
    async with client_for(app) as client:
        assert (await client.get("console/availability")).status_code == 401
        assert (await client.post("relay/claim", headers={**OPERATOR, **SCOPED})).status_code == 204
        assert await app.state.relay.online()
        assert not await app.state.relay.online(team_scope=True)
        assert (await client.post("internal/worker/claim", headers=WORKER)).status_code == 204
        assert (await client.get("console/availability", headers=OPERATOR)).json() == {
            "cluster": "disabled", "modelRelay": "offline",
        }

        assert (await client.post("relay/claim", headers={**OPERATOR, **TEAM_SCOPED})).status_code == 204
        assert await app.state.relay.online(team_scope=True)
        response = await client.get("console/availability", headers=OPERATOR)
        assert response.json() == {"cluster": "disabled", "modelRelay": "online"}
        assert response.headers["cache-control"] == "no-store"


def test_v3_websocket_ticket_preserves_team_scope(tmp_path):
    app = create_app(config(tmp_path, worker_token="w" * 32, model_relay_token="m" * 32))
    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        device = client.post("/api/v1/relay/devices", headers=OPERATOR).json()
        headers = {**OPERATOR, **TEAM_SCOPED,
                   "X-PodPond-Relay-Device": device["deviceId"],
                   "X-PodPond-Relay-Token": device["deviceToken"]}
        ticket = client.post("/api/v1/relay/session-ticket", headers=headers)
        assert ticket.status_code == 201
        with client.websocket_connect("/api/v1/relay/session", subprotocols=["podpond-relay-v1"]) as socket:
            socket.send_json({"type": "authenticate", "ticket": ticket.json()["ticket"]})
            assert socket.receive_json() == {"type": "ready"}
            assert client.portal.call(lambda: app.state.relay.online(team_scope=True))
            client.portal.call(app.state.relay.queue, model_request(team_scoped_request()))
            leased = socket.receive_json()["job"]
            assert [tool["function"]["name"] for tool in leased["request"]["tools"]] == [
                "observe_demo_app", TEAM_TOOL,
            ]


def test_relay_validates_singleton_observation_and_inbound_history():
    request = scoped_request()
    assert observation_enum(model_request(request)) == ["readiness"]
    history = request["messages"]
    for messages in (history + observed_turn("events"),
                     history + observed_turn("readiness") + observed_turn("readiness", "repeated"),
                     history + observed_turn("readiness")[1:],
                     history + observed_turn("readiness")[:1]):
        with pytest.raises(ValueError):
            model_request({**request, "messages": messages})
    assert model_request({**request, "messages": history + observed_turn("readiness")})["messages"][-1]["role"] == "tool"
    observation_enum(request).append("events")
    with pytest.raises(ValueError):
        model_request(request)


@pytest.mark.parametrize("supports_scope", [False, True])
@pytest.mark.parametrize("has_observation", [False, True])
async def test_relay_http_completion_is_bound_to_stored_scope(tmp_path, supports_scope, has_observation):
    settings = config(tmp_path, worker_token="w" * 32, model_relay_token="m" * 32)
    app = create_app(settings)
    async with client_for(app) as client:
        claim_headers = {**OPERATOR, **(SCOPED if supports_scope else {})}
        assert (await client.post("relay/claim", headers=claim_headers)).status_code == 204
        request = scoped_request()
        if has_observation:
            request["messages"].extend(observed_turn("readiness"))
        queued = await app.state.relay.queue(model_request(request))
        claim = (await client.post("relay/claim", headers=claim_headers)).json()
        assert observation_enum(claim["request"]) == (["readiness"] if supports_scope else ["events", "logs", "readiness"])
        job = (await app.state.relay.store.state())["relay_jobs"][queued]
        assert observation_enum(job["request"]) == ["readiness"]
        path = f"relay/{claim['id']}/complete"

        async def complete(kind: str):
            return await client.post(path, headers=OPERATOR, json={
                "leaseToken": claim["leaseToken"], "response": {"choices": [{
                    "message": {"role": "assistant", "tool_calls": [observation_call(kind)]},
                    "finish_reason": "tool_calls",
                }]},
            })

        assert (await complete("events")).status_code == 422
        assert (await complete("readiness")).status_code == (422 if has_observation else 204)


@pytest.mark.parametrize("supports_scope", [False, True])
def test_relay_websocket_claim_respects_ticket_scope_capability(tmp_path, supports_scope):
    app = create_app(config(tmp_path, worker_token="w" * 32, model_relay_token="m" * 32))
    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        device = client.post("/api/v1/relay/devices", headers=OPERATOR).json()
        headers = {**OPERATOR, **(SCOPED if supports_scope else {}),
                   "X-PodPond-Relay-Device": device["deviceId"], "X-PodPond-Relay-Token": device["deviceToken"]}
        ticket = client.post("/api/v1/relay/session-ticket", headers=headers).json()["ticket"]
        with client.websocket_connect("/api/v1/relay/session", subprotocols=["podpond-relay-v1"]) as socket:
            socket.send_json({"type": "authenticate", "ticket": ticket})
            assert socket.receive_json() == {"type": "ready"}
            client.portal.call(app.state.relay.queue, model_request(scoped_request()))
            claim = socket.receive_json()["job"]
            assert observation_enum(claim["request"]) == (["readiness"] if supports_scope else ["events", "logs", "readiness"])
            socket.send_json({"type": "complete", "id": claim["id"], "leaseToken": claim["leaseToken"],
                              "response": {"choices": [{"message": {"tool_calls": [observation_call("events")]},
                                                       "finish_reason": "tool_calls"}]}})
            with pytest.raises(WebSocketDisconnect) as rejected:
                socket.receive_json()
            assert rejected.value.code == 1008


def test_relay_socket_requires_device_ticket_and_fences_leases(tmp_path):
    app = create_app(config(tmp_path, worker_token="w" * 32, model_relay_token="m" * 32))
    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        devices = "/api/v1/relay/devices"
        tickets = "/api/v1/relay/session-ticket"
        endpoint = "/api/v1/relay/session"
        device = client.post(devices, headers=OPERATOR).json()
        device_headers = {**OPERATOR, "X-PodPond-Relay-Device": device["deviceId"],
                          "X-PodPond-Relay-Token": device["deviceToken"]}
        assert client.post(tickets, headers=OPERATOR).status_code == 403
        response = client.post(tickets, headers=device_headers)
        assert response.status_code == 201 and response.headers["cache-control"] == "no-store"
        ticket = response.json()["ticket"]
        protocol = ["podpond-relay-v1"]
        with pytest.raises(WebSocketDisconnect) as anonymous:
            with client.websocket_connect(endpoint):
                pass
        assert anonymous.value.code == 1008
        with client.websocket_connect(endpoint, subprotocols=protocol) as initial:
            initial.send_json({"type": "authenticate", "ticket": ticket})
            assert initial.receive_json() == {"type": "ready"}
            with client.websocket_connect(endpoint, subprotocols=protocol) as replay:
                replay.send_json({"type": "authenticate", "ticket": ticket})
                with pytest.raises(WebSocketDisconnect) as refused:
                    replay.receive_json()
                assert refused.value.code == 1008
            job_id = client.portal.call(app.state.relay.queue, {"messages": []})
            old_claim = initial.receive_json()
            assert old_claim["type"] == "job" and old_claim["job"]["id"] == job_id
        ticket = client.post(tickets, headers=device_headers).json()["ticket"]
        with client.websocket_connect(endpoint, subprotocols=protocol) as replacement:
            replacement.send_json({"type": "authenticate", "ticket": ticket})
            assert replacement.receive_json() == {"type": "ready"}
            new_claim = replacement.receive_json()["job"]
            assert new_claim["id"] == job_id and new_claim["leaseToken"] != old_claim["job"]["leaseToken"]
            assert client.post(f"/api/v1/relay/{job_id}/complete", headers=device_headers, json={
                "leaseToken": new_claim["leaseToken"], "error": "provider_unavailable",
            }).status_code == 409
            replacement.send_json({"type": "complete", "id": job_id, "leaseToken": new_claim["leaseToken"],
                                   "error": "provider_unavailable"})
            assert replacement.receive_json() == {"type": "accepted", "id": job_id}
            assert client.post(f"{devices}/{device['deviceId']}/revoke", headers=OPERATOR).status_code == 204
            with pytest.raises(WebSocketDisconnect) as revoked:
                replacement.receive_json()
            assert revoked.value.code == 1008


def test_relay_socket_closes_before_reissuing_an_expired_lease(tmp_path):
    app = create_app(config(tmp_path, worker_token="w" * 32, model_relay_token="m" * 32))
    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        device = client.post("/api/v1/relay/devices", headers=OPERATOR).json()
        headers = {**OPERATOR, "X-PodPond-Relay-Device": device["deviceId"],
                   "X-PodPond-Relay-Token": device["deviceToken"]}
        ticket = client.post("/api/v1/relay/session-ticket", headers=headers).json()["ticket"]
        relay = app.state.relay
        with client.websocket_connect("/api/v1/relay/session", subprotocols=["podpond-relay-v1"]) as socket:
            socket.send_json({"type": "authenticate", "ticket": ticket})
            assert socket.receive_json() == {"type": "ready"}
            job_id = client.portal.call(relay.queue, {"messages": []})
            assert socket.receive_json()["job"]["id"] == job_id

            async def expire_lease():
                async with relay.store.change() as change:
                    change.state["relay_jobs"][job_id]["leaseUntil"] = 0
                    change.touch()

            client.portal.call(expire_lease)
            with pytest.raises(WebSocketDisconnect) as expired:
                socket.receive_json()
            assert expired.value.code == 1008


async def test_registered_devices_are_owner_bound_and_revocation_fences_jobs(tmp_path):
    settings = config(tmp_path, worker_token="w" * 32, model_relay_token="m" * 32)
    app = create_app(settings)
    async with client_for(app) as client:
        relay = app.state.relay
        relay.require_device = True
        assert (await client.post("relay/claim", headers=OPERATOR)).status_code == 403

        async def enroll():
            response = await client.post("relay/devices", headers=OPERATOR)
            assert response.status_code == 201
            assert response.headers["cache-control"] == "no-store"
            device = response.json()
            return {**OPERATOR, "X-PodPond-Relay-Device": device["deviceId"],
                    "X-PodPond-Relay-Token": device["deviceToken"]}

        headers = await enroll()
        other_headers = await enroll()
        listing = (await client.get("relay/devices", headers=OPERATOR)).json()
        assert all(set(item) == {"deviceId", "online"} for item in listing)
        ident = headers["X-PodPond-Relay-Device"]
        assert (await client.post("relay/claim", headers=headers)).status_code == 204
        assert headers["X-PodPond-Relay-Token"] not in str((await relay.store.state())["relay_devices"])
        model_id = await relay.queue({"messages": []})
        job = (await client.post("relay/claim", headers=headers)).json()
        assert job["id"] == model_id
        result = {"leaseToken": job["leaseToken"], "error": "provider_unavailable"}
        path = f"relay/{model_id}/complete"
        revoke = f"relay/devices/{ident}/revoke"
        assert (await client.post(path, headers=other_headers, json=result)).status_code == 409

        async def another_user():
            return Operator(subject="different-operator", roles=frozenset({"operator"}))

        app.dependency_overrides[require_operator] = another_user
        assert (await client.post(revoke, headers=OPERATOR)).status_code == 204
        assert (await client.post(path, headers=headers, json=result)).status_code == 403
        assert (await client.get("relay/devices", headers=OPERATOR)).json() == []
        del app.dependency_overrides[require_operator]

        assert (await client.post(revoke, headers=OPERATOR)).status_code == 204
        assert (await client.post(path, headers=headers, json=result)).status_code == 403
        assert (await client.post("relay/claim", headers=headers)).status_code == 403
        new_job = (await client.post("relay/claim", headers=other_headers)).json()
        assert new_job["id"] == job["id"] and new_job["leaseToken"] != job["leaseToken"]
        assert (await client.post(path, headers=other_headers,
                                  json={**result, "leaseToken": new_job["leaseToken"]})).status_code == 204


async def test_relay_mode_queues_offline_and_fences_tool_scope(tmp_path):
    from app.cluster import Observation

    metrics_profile = {"memorySeries": [24], "cpuSeries": [17], "errorSeries": [], "limitMi": 128, "labels": ["20:00"]}

    class MetricsCluster(FakeCluster):
        async def observe(self, target, kind):
            if kind == "metrics":
                return Observation({"available": True}, [self.pod["name"]], metrics_profile=metrics_profile)
            return await super().observe(target, kind)

    settings = config(tmp_path, worker_token="w" * 32, model_relay_token="m" * 32,
                      prometheus_url="https://prometheus.internal")
    app = create_app(settings, cluster_override=MetricsCluster())
    async with client_for(app) as client:
        for _ in range(40):
            inventory = (await client.get("console/snapshot", headers=OPERATOR)).json()["pods"]
            if inventory:
                break
            await asyncio.sleep(0.05)
        assert inventory
        submitted = await client.post("router/tasks", headers=OPERATOR, json={"objectives": ["read order-api"]})
        thread_id = submitted.json()["threadIds"][0]
        assert (await client.post("internal/worker/claim", headers=OPERATOR)).status_code == 401
        assert (await client.post("internal/worker/claim", headers=WORKER)).status_code == 204
        thread_path = "threads/" + thread_id
        assert (await client.get(thread_path, headers=OPERATOR)).json()["status"] == "queued"
        assert (await client.post("relay/claim", headers={**OPERATOR, **TEAM_SCOPED})).status_code == 204
        task = (await client.post("internal/worker/claim", headers=WORKER)).json()
        assert task["target"] == "order-api"
        lease = {"taskId": task["id"], "leaseToken": task["leaseToken"]}
        assert (await client.post("internal/worker/heartbeat", headers=WORKER, json=lease)).status_code == 204
        assert (await client.post("internal/worker/heartbeat", headers={**WORKER, "X-PodPond-Worker": "Other"},
                                  json=lease)).status_code == 409
        done = {**lease, "summary": "Consistent readiness", "usage": {"inputTokens": 20, "outputTokens": 10},
                "trace": [
                    {"kind": "tool_call", "tool": "observe_demo_app", "arguments": {"observation": "readiness"}},
                    {"kind": "observation", "tool": "observe_demo_app", "output": {}, "resourceRefs": []},
                    {"kind": "summary", "text": "Consistent readiness"},
                ]}
        premature = await client.post("internal/worker/complete", headers=WORKER, json=done)
        assert premature.status_code == 409, premature.text
        observe = {**lease, "namespace": "demo-app", "target": "order-api", "observation": "readiness"}
        refused = await client.post("internal/worker/observe", headers=WORKER, json={**observe, "target": "redis-store"})
        assert refused.status_code == 403
        response = await client.post("internal/worker/observe", headers=WORKER, json=observe)
        assert response.json()["output"]["pods"][0]["name"] == "order-api-test"
        assert response.json()["output"]["prometheus"] == {"available": True}
        trace = [
            {"kind": "tool_call", "tool": "observe_demo_app", "arguments": {"observation": "readiness"}},
            {"kind": "observation", "tool": "observe_demo_app", "output": response.json()["output"],
             "resourceRefs": response.json()["resourceRefs"]},
            {"kind": "summary", "text": "Consistent readiness"},
        ]
        done["trace"] = trace
        team_reports = [
            {"role": "diagnostician", "summary": "The assigned workload is ready.",
             "usage": {"inputTokens": 7, "outputTokens": 5}},
            {"role": "recovery_reviewer", "summary": "No recovery action is required.",
             "usage": {"inputTokens": 8, "outputTokens": 6}},
        ]
        team_worker_headers = {**WORKER, "X-PodPond-Worker": "Norma-Worker"}
        for report in team_reports:
            progress = {**lease, "role": report["role"], "status": "running"}
            assert (await client.post("internal/worker/progress", headers=team_worker_headers,
                                      json=progress)).status_code == 204
            completed_progress = {**progress, "status": "completed", "summary": report["summary"],
                                  "totalTokens": sum(report["usage"].values())}
            assert (await client.post("internal/worker/progress", headers=team_worker_headers,
                                      json=completed_progress)).status_code == 204
        done["agentTeam"] = team_reports
        tampered = {**done, "trace": [trace[0], {**trace[1], "resourceRefs": ["deployment"],}, trace[2]]}
        assert (await client.post("internal/worker/complete", headers=WORKER, json=tampered)).status_code == 422
        assert (await client.post("internal/worker/complete", headers=WORKER, json=done)).status_code == 202
        assert (await client.post("internal/worker/complete", headers=WORKER, json=done)).status_code == 409
        thread = (await client.get(thread_path, headers=OPERATOR)).json()
        assert thread["totalTokens"] == 30
        assert thread["metricsProfile"] == metrics_profile
        assert "Consistent readiness" in thread["postMortem"]
        assert thread["steps"][-1]["executionTrace"] == trace


async def test_model_relay_requires_both_identities_and_filters_response(tmp_path):
    settings = config(tmp_path, worker_token="w" * 32, model_relay_token="m" * 32)
    async with client_for(create_app(settings)) as client:
        request = {"messages": [
            {"role": "system", "content": "Diagnose readiness"},
            {"role": "user", "content": "Review evidence"},
        ]}
        path = "relay/v1/chat/completions"
        assert (await client.post(path, headers=WORKER, json=request)).status_code == 401
        assert (await client.post(path, headers=MODEL, json=request)).status_code == 503
        assert (await client.post("relay/claim", headers=OPERATOR)).status_code == 204
        pending = asyncio.create_task(client.post(path, headers=MODEL, json=request))
        try:
            async with asyncio.timeout(5):
                for _ in range(40):
                    response = await client.post("relay/claim", headers=OPERATOR)
                    if response.status_code == 200:
                        break
                    await asyncio.sleep(0.05)
                job = response.json()
                complete = f"relay/{job['id']}/complete"
                result = {
                    "choices": [{"message": {"content": "Ready", "reasoning_content": "private"},
                                 "finish_reason": "stop"}],
                    "usage": {"prompt_tokens": 12, "completion_tokens": 2},
                }
                assert (await client.post(complete, headers=OPERATOR, json={
                    "leaseToken": "0" * 32, "response": result,
                })).status_code == 409
                assert (await client.post(complete, headers=OPERATOR, json={
                    "leaseToken": job["leaseToken"], "response": result,
                })).status_code == 204
                completed = await pending
                assert completed.json()["choices"][0]["message"] == {"role": "assistant", "content": "Ready"}
        finally:
            pending.cancel()
            await asyncio.gather(pending, return_exceptions=True)
