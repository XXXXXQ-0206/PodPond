import asyncio
import json
import os
import socket
from contextlib import asynccontextmanager

import httpx
import pytest
import uvicorn
import fakeredis
import fakeredis.aioredis

from app.cluster import ClusterSnapshot, Observation
from app.config import Settings
from app.console import Console
from app.history import read_session_history
from app.main import create_app
from app.store import Store

OPERATOR = {"Authorization": "Bearer operator-test-only"}
WEBHOOK = {"Authorization": "Bearer webhook-test-only"}


class FakeCluster:
    pod = {
        "name": "order-api-test", "namespace": "demo-app", "deployment": "order-api",
        "ready": "1/1", "status": "Running", "restarts": 0, "age": "1m",
        "image": "order:stable", "cpu": "—", "memory": "—", "node": "test",
    }

    async def snapshot(self):
        return ClusterSnapshot([self.pod], [])

    async def tool_targets(self):
        return [self.pod["deployment"]]

    async def observe(self, target, kind):
        if kind == "logs":
            lines = [{"number": n, "timestamp": "20:00", "level": "INFO", "text": str(n)}
                     for n in range(1, 61)]
            return Observation({"lineCount": len(lines)}, [self.pod["name"]], spill={
                "refId": "spill-test", "podName": self.pod["name"], "namespace": "demo-app",
                "lines": lines, "totalLines": len(lines), "compressedTokens": 0,
                "compressionRatio": "100%",
            })
        return Observation({"pods": [self.pod]}, [self.pod["name"]])

    async def close(self):
        pass

    async def pod_logs(self, name):
        assert name == self.pod["name"]
        return await self.observe(name, "logs")


def config(tmp_path, **overrides):
    return Settings(
        _env_file=None, database_url=f"sqlite+aiosqlite:///{tmp_path / 'console.db'}",
        dev_operator_token="operator-test-only", alertmanager_token="webhook-test-only", **overrides,
    )


def alert(namespace="demo-app", status="firing"):
    return {"status": status, "fingerprint": "incident1",
            "labels": {"alertname": "ContainerRestart", "namespace": namespace, "deployment": "order-api"}}


@asynccontextmanager
async def client_for(app):
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://localhost/api/v1/",
        ) as client:
            yield client


async def wait_for_pods(client):
    async with asyncio.timeout(5):
        while True:
            response = await client.get("console/snapshot", headers=OPERATOR)
            response.raise_for_status()
            snapshot = response.json()
            if snapshot["pods"]:
                return snapshot
            await asyncio.sleep(0.05)


async def test_session_history_recovers_evicted_router_items_and_latest_approval(tmp_path):
    settings = config(tmp_path)
    store = Store(settings.database_url.get_secret_value())
    await store.open()
    try:
        service = Console(store)
        original, = await service.submit(["核对就绪状态"], "operator")
        child, = await service.submit(["读取发布记录"], "operator", parent=original)
        unrelated, = await service.submit(["未关联的记录"], "operator")
        approval = {
            "id": "approval:proposal-test", "kind": "approval", "threadId": original,
            "proposal": {"id": "proposal-test"}, "status": "pending",
        }
        async with store.change() as change:
            change.emit("router.item", approval, original)
            change.emit("router.item", {**approval, "status": "approved"}, original)
            change.state["proposals"] = {
                "proposal-test": {"threadId": original, "status": "failed",
                                  "executionDetail": "健康复查未通过"},
            }
            change.snapshot["routerTimeline"] = [
                item for item in change.snapshot["routerTimeline"] if item["threadId"] == unrelated
            ]
            change.snapshot["threads"].append(
                {"id": "T-outside", "namespace": "other", "parentThreadId": original}
            )
            change.emit("router.item", {"id": "outside", "threadId": "T-outside"}, "T-outside")
    finally:
        await store.close()

    async with client_for(create_app(settings)) as client:
        path = f"sessions/{original}"
        assert (await client.get(path)).status_code == 401
        assert (await client.get(path, headers=WEBHOOK)).status_code == 401
        assert (await client.get("sessions/unknown", headers=OPERATOR)).status_code == 404
        assert (await client.get("sessions/T-outside", headers=OPERATOR)).status_code == 404
        response = await client.get(path, headers=OPERATOR)
        assert response.status_code == 200
        assert response.headers["Cache-Control"] == "no-store"
        history = response.json()
        assert history["thread"]["id"] == original
        assert [item["id"] for item in history["relatedThreads"]] == [child]
        timeline = history["routerTimeline"]
        assert [item["threadId"] for item in timeline] == [original, original, child, child, original]
        assert timeline[0]["text"] == "核对就绪状态"
        assert timeline[2]["text"] == "读取发布记录"
        assert timeline[-1]["status"] == "rejected"
        assert timeline[-1]["instruction"] == "变更未完成：健康复查未通过"
        child_history = (await client.get(f"sessions/{child}", headers=OPERATOR)).json()
        assert child_history["thread"]["id"] == child
        assert child_history["relatedThreads"] == []
        assert len(child_history["routerTimeline"]) == 2


@pytest.mark.parametrize(("message", "expected"), [
    ("检查 order-api 的日志，接着查看 redis-store 的事件。\n有异常的时间点请注明。",
     [("order-api", "logs"), ("redis-store", "events")]),
    ("请检查 Redis 的日志和 order-api 的近期事件。",
     [("redis-store", "logs"), ("order-api", "events")]),
    ("请检查 order-api 的近期事件和 Redis 的日志。",
     [("order-api", "events"), ("redis-store", "logs")]),
    ("检查 Redis 和 order-api 的日志",
     [("redis-store", "logs"), ("order-api", "logs")]),
])
async def test_router_message_fans_out_and_preserves_one_conversation_turn(tmp_path, message, expected):
    app = create_app(config(tmp_path))
    async with client_for(app) as client:
        instance = app.state.console
        async with instance.store.change() as change:
            change.snapshot["pods"] = [
                FakeCluster.pod,
                {**FakeCluster.pod, "name": "redis-store-test", "deployment": "redis-store"},
            ]
            change.touch()

        response = await client.post("router/tasks", headers=OPERATOR, json={"message": message})
        assert response.status_code == 202
        first, second = response.json()["threadIds"]
        state = await instance.store.state()
        assert [(state["jobs"][identifier]["target"], state["jobs"][identifier]["observation"])
                for identifier in (first, second)] == expected
        assert [thread["objective"] for thread in state["snapshot"]["threads"]] == [message, message]
        assert [item["text"] for item in state["snapshot"]["routerTimeline"] if item.get("role") == "user"] == [message]
        assert all(thread["namespace"] == "demo-app" and thread["pendingApproval"] is None
                   for thread in state["snapshot"]["threads"])


async def test_router_follow_up_uses_copied_id_and_rejects_ambiguous_target(tmp_path):
    app = create_app(config(tmp_path))
    async with client_for(app) as client:
        instance = app.state.console
        async with instance.store.change() as change:
            change.snapshot["pods"] = [
                FakeCluster.pod,
                {**FakeCluster.pod, "name": "redis-store-test", "deployment": "redis-store"},
            ]
            change.touch()

        async def submit(**body):
            return await client.post("router/tasks", headers=OPERATOR, json=body)

        original, = (await submit(objectives=["诊断 order-api"])).json()["threadIds"]
        child, = (await submit(message="请你继续检查 order-api 的事件。")).json()["threadIds"]
        _, = (await submit(objectives=["再次诊断 order-api"])).json()["threadIds"]
        before = await instance.store.snapshot()
        for prompt in ("继续检查 order-api 日志", f"继续检查 {original} 的 redis-store 日志"):
            rejected = await submit(message=prompt)
            assert rejected.status_code == 422
            assert rejected.json()["detail"].startswith("无法确定要跟进的事务")
        assert (await submit(message="检查 order-api\x00 的日志")).status_code == 422
        assert (await instance.store.snapshot()) == before

        follow_up, = (await submit(message=f"在 {child.upper()} 里继续检查日志")).json()["threadIds"]
        state = await instance.store.state()
        threads = {thread["id"]: thread for thread in state["snapshot"]["threads"]}
        assert threads[child]["parentThreadId"] == original
        assert threads[follow_up]["parentThreadId"] == child
        assert state["jobs"][follow_up]["target"] == "order-api"
        assert state["jobs"][follow_up]["observation"] == "logs"


async def test_alert_dedup_persists_across_restart_and_observes_read_only(tmp_path):
    settings = config(tmp_path)
    async with client_for(create_app(settings)) as client:
        assert (await client.get("console/snapshot")).status_code == 401
        payload = {"alerts": [alert(), alert("monitoring")]}
        assert (await client.post("webhooks/alertmanager", headers=OPERATOR, json=payload)).status_code == 401
        first, second = await asyncio.gather(*(
            client.post("webhooks/alertmanager", headers=WEBHOOK, json=payload) for _ in range(2)
        ))
        assert [first.status_code, second.status_code] == [202, 202]
        (thread_id,) = first.json()["threadIds"] + second.json()["threadIds"]
        assert (await client.get(f"threads/{thread_id}", headers=OPERATOR)).json()["status"] == "queued"

    app = create_app(settings, cluster_override=FakeCluster())
    async with client_for(app) as client:
        for _ in range(50):
            result = (await client.get(f"threads/{thread_id}", headers=OPERATOR)).json()
            if result["status"] == "resolved":
                break
            await asyncio.sleep(0.05)
        assert result["status"] == "resolved"
        assert result["steps"][0]["toolCall"]["output"]["pods"][0]["image"] == "order:stable"
        assert result["totalTokens"] == 0
        assert result["pendingApproval"] is None
        denied = await client.post(f"threads/{thread_id}/approve", headers=OPERATOR, json={
            "proposalId": "proposal-" + "0" * 32,
        })
        assert denied.status_code == 409
        snapshot = await wait_for_pods(client)
        assert snapshot["rawAlertCount"] == 4
        assert snapshot["suppressedCount"] == 3
        assert snapshot["auditLogs"][0]["decision"] == "observed"
        assert snapshot["pods"][0]["name"] == "order-api-test"
        response = await client.get("pods/order-api-test/logs", headers=OPERATOR)
        assert response.status_code == 200
        assert len(response.json()["lines"]) == 60
        assert (await client.get("pods/order-api/logs", headers=OPERATOR)).status_code == 404


async def test_alert_lifecycle_deduplicates_long_firing_and_rejects_late_notifications(tmp_path, monkeypatch):
    settings = config(tmp_path)
    now = [1_800_000_000.0]
    monkeypatch.setattr("app.console.time", lambda: now[0])
    first = "2027-01-01T00:00:00.123456789Z"
    second = "2027-01-01T01:00:00Z"
    third = "2027-01-01T02:00:00Z"

    async def deliver(client, started_at, status="firing"):
        result = await client.post("webhooks/alertmanager", headers=WEBHOOK,
                                   json={"alerts": [{**alert(status=status), "startsAt": started_at}]})
        assert result.status_code == 202
        return result.json()["threadIds"]

    async with client_for(create_app(settings)) as client:
        old, = await deliver(client, first)
        now[0] += 3600
        assert await deliver(client, first) == []
        assert await deliver(client, first, "resolved") == []
        assert await deliver(client, first) == []

    async with client_for(create_app(settings)) as client:
        assert await deliver(client, first) == []
        current, = await deliver(client, second)
        assert current != old
        assert await deliver(client, first, "resolved") == []
        assert await deliver(client, second) == []
        assert await deliver(client, second, "resolved") == []
        assert await deliver(client, second, "resolved") == []
        assert await deliver(client, third, "resolved") == []
        assert await deliver(client, third) == []

        snapshot = (await client.get("console/snapshot", headers=OPERATOR)).json()
        assert {thread["id"] for thread in snapshot["threads"]} == {old, current}
        notices = [item["threadId"] for item in snapshot["routerTimeline"]
                   if item.get("text") == "Alertmanager 已报告告警解除。"]
        assert notices == [old, current]
        assert any(item["rule"] == "stale_notification" for item in snapshot["suppressedAlerts"])


async def test_spill_pagination_and_lost_lease_fencing(tmp_path, monkeypatch):
    store = Store(config(tmp_path).database_url.get_secret_value())
    await store.open()
    try:
        fake_clock = [100.0]
        monkeypatch.setattr("app.console.time", lambda: fake_clock[0])
        instance = Console(store, FakeCluster())
        (parent,) = await instance.submit(["read"], "operator")
        parent_lease = await instance.lease()
        assert await instance.finish(parent_lease, None, 1)
        (child,) = await instance.submit(["logs"], "operator", parent=parent, target="order-api", observation="logs")
        first = await instance.lease()
        fake_clock[0] += 91
        second = await instance.lease()
        assert second.thread_id == first.thread_id == child
        assert second.generation != first.generation
        assert not await instance.finish(first, None, 1)
        assert await instance.finish(second, await FakeCluster().observe("order-api", "logs"), 1)
    finally:
        await store.close()
    async with client_for(create_app(config(tmp_path))) as client:
        page = (await client.get("spill/spill-test", headers=OPERATOR)).json()
        assert len(page["lines"]) == 50
        rest = (await client.get("spill/spill-test?cursor=" + page["nextCursor"], headers=OPERATOR)).json()
        assert len(rest["lines"]) == 10
        assert rest["lines"][0]["number"] == 51


async def test_transient_observation_failure_retries_without_resolving_thread(tmp_path, monkeypatch):
    store = Store(config(tmp_path).database_url.get_secret_value())
    await store.open()

    class FailOnce(FakeCluster):
        attempts = 0

        async def observe(self, target, kind):
            self.attempts += 1
            if self.attempts == 1:
                raise RuntimeError("simulated connection reset")
            return await super().observe(target, kind)

    now = [1_000.0]
    monkeypatch.setattr("app.console.time", lambda: now[0])
    cluster = FailOnce()
    instance = Console(store, cluster)
    try:
        (thread_id,) = await instance.submit(["inspect order-api"], "operator")
        assert await instance.run_one()
        snapshot = await store.snapshot()
        thread = next(item for item in snapshot["threads"] if item["id"] == thread_id)
        assert thread["status"] == "queued"
        assert thread["postMortem"] is None
        assert (await instance.lease()) is None

        now[0] += 1
        assert await instance.run_one()
        snapshot = await store.snapshot()
        thread = next(item for item in snapshot["threads"] if item["id"] == thread_id)
        assert thread["status"] == "resolved"
        assert cluster.attempts == 2
    finally:
        await store.close()


async def test_watchdog_marks_expired_worker_and_lease_is_fenced(tmp_path, monkeypatch):
    store = Store(config(tmp_path).database_url.get_secret_value())
    await store.open()
    now = [2_000.0]
    monkeypatch.setattr("app.console.time", lambda: now[0])
    instance = Console(store, FakeCluster())
    try:
        (thread_id,) = await instance.submit(["inspect order-api"], "operator")
        lease = await instance.lease("observer-test")
        assert lease.thread_id == thread_id
        assert (await store.snapshot())["watchdogLogs"][0]["status"] == "RUNNING"

        now[0] += 91
        replacement = await instance.lease("observer-replacement")
        assert replacement.thread_id == thread_id
        assert replacement.generation != lease.generation
        assert not await instance.finish(lease, await FakeCluster().observe("order-api", "readiness"), 1)

        now[0] += 46
        await instance.sweep_watchdog()
        statuses = {row["worker"]: row["status"] for row in (await store.snapshot())["watchdogLogs"]}
        assert statuses["observer-test"] == "STALE"
        assert statuses["observer-replacement"] == "STALE"
    finally:
        await store.close()


async def test_postgres_projection_commits_when_redis_wakeup_is_unavailable(tmp_path):
    settings = config(tmp_path)

    class RedisUnavailable:
        async def notify(self, cursor, queued=()):
            raise TimeoutError("simulated Redis outage")

        async def ready(self):
            return False

        async def close(self):
            pass

        async def subscribe(self):
            yield None

    store = Store(settings.database_url.get_secret_value(), RedisUnavailable())
    await store.open()
    try:
        instance = Console(store)
        (thread_id,) = await instance.submit(["persist despite redis issue"], "operator")
        snapshot = await store.snapshot()
        assert any(item["id"] == thread_id for item in snapshot["threads"])
        # Redis pub/sub messages are transient. The PostgreSQL journal remains durable.
        assert [item["type"] for item in await store.events_after(0)] == [
            "thread.updated", "router.item", "router.item",
        ]
    finally:
        await store.close()


async def test_sse_replays_after_last_event_id_over_http(tmp_path):
    app = create_app(config(tmp_path))
    config_uvicorn = uvicorn.Config(app, log_level="error", ws="none", loop="asyncio", proxy_headers=False)
    server = uvicorn.Server(config_uvicorn)
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        port = listener.getsockname()[1]
        process = asyncio.create_task(server.serve(sockets=[listener]))
        try:
            async with asyncio.timeout(10):
                while not server.started:
                    await asyncio.sleep(0.01)
            async with httpx.AsyncClient(base_url=f"http://127.0.0.1:{port}/api/v1/", timeout=5) as client:
                response = await client.post("router/tasks", headers=OPERATOR, json={"objectives": ["read"]})
                assert response.status_code == 202
                assert (await client.get("events/stream?after=999", headers=OPERATOR)).status_code == 409
                headers = {**OPERATOR, "Last-Event-ID": "1"}
                async with client.stream("GET", "events/stream?after=0", headers=headers) as stream:
                    assert stream.status_code == 200
                    async for line in stream.aiter_lines():
                        if line.startswith("data: "):
                            event = json.loads(line[6:])
                            assert event["id"] == "2"
                            assert event["type"] == "router.item"
                            break
        finally:
            server.should_exit = True
            await asyncio.wait_for(process, 10)


async def test_redis_event_notification_wakes_sse_without_poll_delay(tmp_path):
    server_state = fakeredis.FakeServer()
    publisher = fakeredis.aioredis.FakeRedis(server=server_state, decode_responses=True)
    subscriber = fakeredis.aioredis.FakeRedis(server=server_state, decode_responses=True)
    from app.notifier import RedisNotifier

    app = create_app(
        config(tmp_path),
        notifier_override=RedisNotifier(publisher, "podpond:api-test"),
    )
    app.state.sse_test_subscriber = RedisNotifier(subscriber, "podpond:api-test")
    config_uvicorn = uvicorn.Config(app, log_level="error", ws="none", loop="asyncio", proxy_headers=False)
    server = uvicorn.Server(config_uvicorn)
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        port = listener.getsockname()[1]
        process = asyncio.create_task(server.serve(sockets=[listener]))
        try:
            async with asyncio.timeout(10):
                while not server.started:
                    await asyncio.sleep(0.01)
            async with httpx.AsyncClient(base_url=f"http://127.0.0.1:{port}/api/v1/", timeout=5) as client:
                async with client.stream("GET", "events/stream?after=0", headers=OPERATOR) as stream:
                    assert stream.status_code == 200
                    iterator = stream.aiter_lines()
                    assert await asyncio.wait_for(anext(iterator), timeout=2) == ": connected"
                    assert await asyncio.wait_for(anext(iterator), timeout=2) == ""
                    await asyncio.sleep(0.05)
                    response = await client.post(
                        "router/tasks", headers=OPERATOR, json={"objectives": ["read order-api"]},
                    )
                    assert response.status_code == 202
                    async with asyncio.timeout(2):
                        while True:
                            line = await anext(iterator)
                            if line.startswith("data: "):
                                event = json.loads(line[6:])
                                assert event["type"] == "thread.updated"
                                break
        finally:
            server.should_exit = True
            await asyncio.wait_for(process, 10)
            await app.state.sse_test_subscriber.close()


@pytest.mark.skipif(not os.getenv("PODPOND_TEST_POSTGRES_URL"), reason="PostgreSQL test endpoint is unset")
async def test_postgresql_transaction_and_replay():
    store = Store(os.environ["PODPOND_TEST_POSTGRES_URL"])
    await store.open()
    try:
        instance = Console(store)
        before = int((await store.snapshot())["cursor"])
        ((first,), (second,)) = await asyncio.gather(
            instance.submit(["test a"], "test"), instance.submit(["test b"], "test"),
        )
        after = int((await store.snapshot())["cursor"])
        assert after - before == 6
        events = await store.events_after(before)
        assert [int(event["id"]) for event in events[:6]] == list(range(before + 1, after + 1))
        history = await read_session_history(store, first)
        assert history["thread"]["id"] == first
        assert all(item["threadId"] == first for item in history["routerTimeline"])
        assert history["routerTimeline"][0]["text"] == "test a"
        assert (await read_session_history(store, second))["routerTimeline"][0]["text"] == "test b"
    finally:
        await store.close()


async def test_metrics_endpoint_and_queued_thread_cancellation(tmp_path):
    app = create_app(config(tmp_path))
    async with client_for(app) as client:
        submitted = await client.post("router/tasks", headers=OPERATOR, json={"objectives": ["read order-api"]})
        assert submitted.status_code == 202
        (thread_id,) = submitted.json()["threadIds"]

        cancelled = await client.post(f"threads/{thread_id}/cancel", headers=OPERATOR)
        assert cancelled.status_code == 200
        assert cancelled.json() == {"cancelled": True, "threadId": thread_id}

        thread = (await client.get(f"threads/{thread_id}", headers=OPERATOR)).json()
        assert thread["status"] == "resolved"
        assert thread["outcome"] == "cancelled"
        assert (await client.post(f"threads/{thread_id}/cancel", headers=OPERATOR)).status_code == 409

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as root_client:
        metrics_response = await root_client.get("/metrics")
        assert metrics_response.status_code == 200
        assert "podpond_http_requests_total" in metrics_response.text
        assert "podpond_threads_active" in metrics_response.text


def test_cluster_policy_loads_override_file(tmp_path):
    from app.policy import load_policy

    policy_file = tmp_path / "policy.json"
    policy_file.write_text(json.dumps({
        "namespace": "demo-app",
        "workloads": [
            {"name": "order-api", "aliases": ["orders"], "allowScale": True, "minReplicas": 1, "maxReplicas": 4},
        ],
    }), encoding="utf-8")
    loaded = load_policy(str(policy_file))
    assert loaded.alias_map()["orders"] == "order-api"
    assert loaded.rule_for("order-api").max_replicas == 4


async def test_pod_scoped_alert_resolves_to_deployment_and_deduplicates(tmp_path):
    settings = config(tmp_path)
    async with client_for(create_app(settings, cluster_override=FakeCluster())) as client:
        await wait_for_pods(client)
        prom_pod_alert = {
            "status": "firing",
            "fingerprint": "prom-oom-pod-1",
            "startsAt": "2027-01-01T00:00:05Z",
            "labels": {
                "alertname": "DemoPodOOMKilled",
                "namespace": "demo-app",
                "pod": "order-api-test",
                "severity": "warning",
            },
        }
        second_pod_alert = {
            "status": "firing",
            "fingerprint": "prom-oom-pod-2",
            "startsAt": "2027-01-01T00:00:15Z",
            "labels": {
                "alertname": "DemoPodOOMKilled",
                "namespace": "demo-app",
                "pod": "order-api-688964bc4f-pm4zj",
                "severity": "warning",
            },
        }
        first_res = await client.post("webhooks/alertmanager", headers=WEBHOOK, json={"alerts": [prom_pod_alert]})
        second_res = await client.post("webhooks/alertmanager", headers=WEBHOOK, json={"alerts": [second_pod_alert]})
        assert first_res.status_code == 202 and second_res.status_code == 202
        (thread_id,) = first_res.json()["threadIds"]
        assert second_res.json()["threadIds"] == []
        thread = (await client.get(f"threads/{thread_id}", headers=OPERATOR)).json()
        assert thread["target"] == "order-api"
        snapshot = (await client.get("console/snapshot", headers=OPERATOR)).json()
        assert snapshot["suppressedAlerts"][0]["rule"] == "duplicate"
        assert snapshot["suppressedAlerts"][0]["target"] == "demo-app/order-api"


async def test_router_message_persists_thinking_level_attachments_and_shapes_worker_claim(tmp_path):
    settings = config(tmp_path, worker_token="w" * 32, model_relay_token="m" * 32)
    async with client_for(create_app(settings, cluster_override=FakeCluster())) as client:
        await wait_for_pods(client)
        device = (await client.post("relay/devices", headers=OPERATOR)).json()
        await client.post("relay/claim", headers={
            **OPERATOR,
            "X-PodPond-Relay-Scope": "assigned-observation-v4",
            "X-PodPond-Relay-Device": device["deviceId"],
            "X-PodPond-Relay-Token": device["deviceToken"],
        })
        worker_headers = {"Authorization": "Bearer " + "w" * 32, "X-PodPond-Worker": "Norma-Test"}
        res_none = await client.post("router/tasks", headers=OPERATOR, json={
            "message": "检查 order-api 的就绪状态",
            "thinkingLevel": "none",
            "attachments": [{"name": "pod.yaml", "kind": "text", "mimeType": "application/yaml", "size": 32, "content": "memory: 128Mi"}],
        })
        assert res_none.status_code == 202
        claim_none = await client.post("internal/worker/claim", headers=worker_headers)
        assert claim_none.status_code == 200
        claimed_none = claim_none.json()
        assert claimed_none["thinkingLevel"] == "none"
        assert claimed_none["allowedObservations"] == ["readiness"]
        assert claimed_none["attachments"][0]["name"] == "pod.yaml"

        res_ultra = await client.post("router/tasks", headers=OPERATOR, json={
            "message": "检查 order-api 的日志",
            "thinkingLevel": "ultra",
            "model": "deepseek-v4.1",
        })
        assert res_ultra.status_code == 202
        claim_ultra = await client.post("internal/worker/claim", headers=worker_headers)
        assert claim_ultra.status_code == 200
        claimed_ultra = claim_ultra.json()
        assert claimed_ultra["thinkingLevel"] == "ultra"
        assert claimed_ultra["model"] == "deepseek-v4.1"
        assert len(claimed_ultra["allowedObservations"]) == 6

        snapshot = (await client.get("console/snapshot", headers=OPERATOR)).json()
        user_items = [item for item in snapshot["routerTimeline"] if item.get("role") == "user"]
        assert user_items[-2]["thinkingLevel"] == "none"
        assert user_items[-2]["attachments"][0]["name"] == "pod.yaml"
        assert user_items[-1]["thinkingLevel"] == "ultra"
        assert user_items[-1]["model"] == "deepseek-v4.1"
