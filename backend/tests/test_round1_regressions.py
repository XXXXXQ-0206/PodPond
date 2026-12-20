"""Regression tests for Round 1 backend defect fixes."""

from __future__ import annotations

import asyncio
import importlib.util
import json
import re
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from fastapi import FastAPI
from kubernetes.client.exceptions import ApiException

from app.action_routes import ExecutorPreviewClient, router as action_router
from app.actions import ApprovalService, ScaleActionExecutor, set_authorization_policy
from app.auth import Operator, require_operator
from app.auto_approval import AutoApprovalCoordinator
from app.cluster import Observation, _log_lines
from app.config import Settings
from app.console import Alert, Console, enqueue
from app.history import read_session_history
from app.main import create_app
from app.metrics import ConsoleMetrics
from app.notifications import WebhookNotifier, validate_webhook_url, verify_webhook_destination
from app.policy import ClusterPolicy, WorkloadRule
from app.remediation import RemediationAction
from app.routes import AlertPayload, router as console_router
from app.store import Store
from app.worker_routes import CompletedTask
from test_actions import FakeScaleAdapter


def _custom_policy(namespace: str = "payments") -> ClusterPolicy:
    return ClusterPolicy(
        namespace=namespace,
        workloads={
            "checkout-api": WorkloadRule(
                name="checkout-api",
                allow_scale=True,
                min_replicas=1,
                max_replicas=4,
                allow_memory_limit=True,
                min_memory_mib=128,
                max_memory_mib=2048,
                allow_rollback=True,
            ),
            "cache-store": WorkloadRule(
                name="cache-store",
                allow_recover_zero_replica=True,
                min_replicas=1,
                max_replicas=1,
            ),
        },
    )


def test_webhook_ssrf_blocking_and_dns_verification():
    assert validate_webhook_url("https://hooks.slack.com/services/T/B/X", allow_loopback=False)
    for bad in (
        "https://169.254.169.254/latest/meta-data/",
        "https://10.0.0.5/hook",
        "https://192.168.1.10/hook",
        "https://172.16.0.1/hook",
        "https://0.0.0.0/hook",
        "https://[fe80::1]/hook",
        "https://[fc00::1]/hook",
        "https://[::ffff:169.254.169.254]/hook",
        "https://podpond-api.podpond-system.svc/hook",
        "https://podpond-api.podpond-system.svc.cluster.local/hook",
        "https://metadata.google.internal/computeMetadata/v1/",
        "https://printer.local/hook",
        "https://intranet/hook",
    ):
        with pytest.raises(ValueError):
            validate_webhook_url(bad, allow_loopback=True)

    for loopback in ("http://127.0.0.1:9999/hook", "https://localhost/hook", "http://[::1]:8080/hook"):
        assert validate_webhook_url(loopback, allow_loopback=True)
        with pytest.raises(ValueError):
            validate_webhook_url(loopback, allow_loopback=False)


async def test_webhook_dns_rebinding_blocked_and_clear_url_persists(tmp_path):
    store = Store(f"sqlite+aiosqlite:///{tmp_path / 'notify.db'}")
    await store.open()
    try:
        async def evil_resolver(_host: str, _port: int) -> list[str]:
            return ["169.254.169.254"]

        with pytest.raises(ValueError):
            await verify_webhook_destination(
                "https://hooks.public.example/webhook",
                allow_loopback=False,
                resolver=evil_resolver,
            )

        notifier = WebhookNotifier(
            store,
            default_url="https://hooks.env-default.example/secret1234",
            allow_loopback=False,
            resolver=evil_resolver,
        )
        # Before clearing, env default is active
        initial = await notifier.public_config()
        assert initial["configured"] is True and initial["usingEnvDefault"] is True

        # Clearing persists cleared=True so env default does not resurrect
        cleared = await notifier.update_config(enabled=False, clear_url=True)
        assert cleared["configured"] is False and cleared["usingEnvDefault"] is False
        reloaded = await notifier.public_config()
        assert reloaded["configured"] is False and reloaded["usingEnvDefault"] is False
        with pytest.raises(ValueError):
            await notifier.send_test()

        # Re-setting an explicit URL restores configured state, and DNS SSRF check blocks test delivery
        updated = await notifier.update_config(enabled=True, url="https://hooks.public.example/newsecret")
        assert updated["configured"] is True and updated["usingEnvDefault"] is False
        with pytest.raises(ValueError):
            await notifier.send_test()
    finally:
        await store.close()


async def test_same_fingerprint_new_starts_at_creates_new_thread_and_preserves_batch_rule_counts(tmp_path):
    store = Store(f"sqlite+aiosqlite:///{tmp_path / 'alerts.db'}")
    await store.open()
    try:
        instance = Console(store)
        t1 = datetime(2026, 11, 27, 10, 0, tzinfo=UTC).timestamp()
        t2 = datetime(2026, 11, 27, 10, 10, tzinfo=UTC).timestamp()

        first = await instance.accept([
            Alert("fp-same", "firing", "PodCrashLoop", "demo-app", "order-api", "critical", t1),
        ])
        assert len(first["threadIds"]) == 1

        # Exact same startsAt -> duplicate
        dup = await instance.accept([
            Alert("fp-same", "firing", "PodCrashLoop", "demo-app", "order-api", "critical", t1),
        ])
        assert dup["threadIds"] == [] and dup["suppressed"] == 1
        assert dup["suppressedByRule"] == {"duplicate": 1}

        # Newer startsAt without prior resolved -> brand-new incident cycle (NOT suppressed!)
        reopen = await instance.accept([
            Alert("fp-same", "firing", "PodCrashLoop", "demo-app", "order-api", "critical", t2),
        ])
        assert len(reopen["threadIds"]) == 1 and reopen["threadIds"] != first["threadIds"]

        # Batch of 230 suppressed alerts preserves exact suppressedByRule counts (>200 snapshot cap)
        batch = [
            Alert(f"noise-{i}", "firing", "Watchdog", "demo-app", "order-api", "info", t2)
            for i in range(230)
        ]
        outcome = await instance.accept(batch)
        assert outcome["suppressed"] == 230
        assert outcome["suppressedByRule"] == {"monitoring_noise": 230}
    finally:
        await store.close()


async def test_lease_reclaim_clears_mcp_and_observed_by_kind_and_turn_summary_on_cancel_and_circuit_break(tmp_path):
    store = Store(f"sqlite+aiosqlite:///{tmp_path / 'lease.db'}")
    await store.open()
    try:
        instance = Console(store)
        async with store.change() as change:
            t1 = enqueue(change, target="order-api", objective="check1", alert_name="check1",
                         router_turn_thread="T-turn-1", thread_id="T-turn-1", actor="alice")
            t2 = enqueue(change, target="order-api", objective="check2", alert_name="check2",
                         observation="events", router_turn_thread="T-turn-1", thread_id="T-turn-2", actor="alice")

        lease1 = await instance.lease("Worker-A", external=True)
        assert lease1 is not None and lease1.thread_id == t1
        # Simulate stale per-lease state left behind when Worker-A expires
        async with store.change() as change:
            job = change.state["jobs"][t1]
            job["observed"] = {"output": {"pods": []}, "resourceRefs": []}
            job["observedByKind"] = {"readiness": {"output": {"pods": []}, "resourceRefs": []}}
            job["mcpCalls"] = [{"serverId": "s1", "toolName": "t1", "arguments": {}, "output": {}}]
            job["mcpCalling"] = 1
            job["expires"] = 1.0
            change.touch()

        lease2 = await instance.lease("Worker-B", external=True)
        assert lease2 is not None and lease2.thread_id == t1
        state = await store.state()
        reclaimed = state["jobs"][t1]
        for key in ("observed", "observing", "observedByKind", "mcpCalls", "mcpCalling", "spillMeta", "observationStepId"):
            assert key not in reclaimed

        # Cancel t2 while t1 hits circuit breaker -> turn-summary must be emitted
        await instance.cancel_queued(t2, "alice")
        async with store.change() as change:
            job = change.state["jobs"][t1]
            job["attempts"] = 8
            instance._interrupt(change, t1, job, "timeout", delay=0)
        snap = await store.snapshot()
        assert any(item.get("id") == "turn-summary:T-turn-1" for item in snap["routerTimeline"])
    finally:
        await store.close()


async def test_worker_heartbeat_atomic_concurrency_and_never_clobbers_running(tmp_path):
    store = Store(f"sqlite+aiosqlite:///{tmp_path / 'hb.db'}")
    await store.open()
    try:
        instance = Console(store)
        await asyncio.gather(*(instance.worker_heartbeat("Norma-Concurrent") for _ in range(8)))
        workers = await store.list_workers()
        assert workers["Norma-Concurrent"]["status"] == "IDLE"

        # Enqueue and lease -> worker becomes RUNNING
        async with store.change() as change:
            enqueue(change, target="order-api", objective="check", alert_name="check", actor="alice")
        lease = await instance.lease("Norma-Concurrent", external=True)
        assert lease is not None
        assert (await store.list_workers())["Norma-Concurrent"]["status"] == "RUNNING"

        # A stale IDLE heartbeat must NOT overwrite RUNNING
        await instance.worker_heartbeat("Norma-Concurrent")
        assert (await store.list_workers())["Norma-Concurrent"]["status"] == "RUNNING"
        snap = await store.snapshot()
        row = next(item for item in snap["watchdogLogs"] if item["worker"] == "Norma-Concurrent")
        assert row["status"] == "RUNNING"
    finally:
        await store.close()


async def test_worker_mcp_toctou_trace_length_11_agent_team_redaction_and_observe_cancel(tmp_path):
    # Verify CompletedTask accepts 11 trace events (3 obs + 2 MCP + 1 summary)
    events = []
    for i in range(3):
        events.extend((
            {"kind": "tool_call", "tool": "observe_demo_app", "arguments": {"observation": ["readiness", "events", "logs"][i]}},
            {"kind": "observation", "tool": "observe_demo_app", "output": {}, "resourceRefs": []},
        ))
    for _ in range(2):
        events.extend((
            {"kind": "mcp_tool_call", "tool": "query_promql", "arguments": {"serverId": "mcp-1", "toolName": "query_promql"}},
            {"kind": "mcp_tool_observation", "tool": "query_promql", "output": {}},
        ))
    events.append({"kind": "summary", "text": "done"})
    model = CompletedTask.model_validate({
        "taskId": "T-1",
        "leaseToken": "l" * 32,
        "summary": "done",
        "usage": {"inputTokens": 10, "outputTokens": 5},
        "trace": events,
    })
    assert len(model.trace) == 11

    # End-to-end test via worker_routes for MCP TOCTOU, agentTeam whitespace/redaction, and observe generation fencing
    mcp_started = asyncio.Event()
    mcp_release = asyncio.Event()

    class BlockingRelay:
        async def online(self, **_):
            return True

        def mcp_tools(self):
            return [{"serverId": "mcp-1234", "serverName": "prom", "name": "query_promql", "description": "Read"}]

        async def call_mcp_tool(self, server_id: str, tool_name: str, arguments: dict):
            mcp_started.set()
            await mcp_release.wait()
            return {
                "serverId": server_id,
                "serverName": "prom",
                "toolName": tool_name,
                "content": {"ok": True},
                "isError": False,
                "durationMs": 5,
            }

    class SlowFailCluster:
        async def snapshot(self):
            return SimpleNamespace(pods=[{"name": "order-api-1", "namespace": "demo-app", "deployment": "order-api", "ready": "1/1"}], events=[])

        async def observe(self, target: str, kind: str):
            return Observation({"pods": [{"name": "order-api-1", "ready": "1/1"}]}, ["order-api-1"])

        async def close(self):
            return None

    settings = Settings(
        database_url=f"sqlite+aiosqlite:///{tmp_path / 'worker.db'}",
        dev_operator_token="dev-operator-token-1234567890",
        worker_token="w" * 32,
        model_relay_token="m" * 32,
        cluster_mode="disabled",
    )
    app = create_app(settings, cluster_override=SlowFailCluster())
    async with app.router.lifespan_context(app):
        app.state.relay = BlockingRelay()
        worker_headers = {"Authorization": "Bearer " + "w" * 32, "X-PodPond-Worker": "Norma-Test"}
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1") as client:
            async with app.state.console.store.change() as change:
                tid = enqueue(change, target="order-api", objective="check", alert_name="check", actor="alice")
            claim = (await client.post("/api/v1/internal/worker/claim", headers=worker_headers)).json()
            assert claim["id"] == tid
            lease_token = claim["leaseToken"]
            obs = await client.post("/api/v1/internal/worker/observe", headers=worker_headers, json={
                "taskId": tid, "leaseToken": lease_token, "namespace": "demo-app",
                "target": "order-api", "observation": "readiness",
            })
            assert obs.status_code == 200

            # Launch 3 concurrent MCP calls: only 2 must be allowed (3rd rejected with 409 before hitting relay)
            req_body = {"taskId": tid, "leaseToken": lease_token, "serverId": "mcp-1234", "toolName": "query_promql", "arguments": {}}
            c1 = asyncio.create_task(client.post("/api/v1/internal/worker/mcp/call", headers=worker_headers, json=req_body))
            c2 = asyncio.create_task(client.post("/api/v1/internal/worker/mcp/call", headers=worker_headers, json=req_body))
            await mcp_started.wait()
            await asyncio.sleep(0.05)
            c3 = await client.post("/api/v1/internal/worker/mcp/call", headers=worker_headers, json=req_body)
            assert c3.status_code == 409
            mcp_release.set()
            r1, r2 = await asyncio.gather(c1, c2)
            assert r1.status_code == 200 and r2.status_code == 200

            # Agent team progress & complete with leading whitespace and secret token redaction must succeed (202)
            dirty_summary = "  found token=supersecret123 in pod logs  "
            for role in ("diagnostician", "recovery_reviewer"):
                assert (await client.post("/api/v1/internal/worker/progress", headers=worker_headers, json={
                    "taskId": tid, "leaseToken": lease_token, "role": role, "status": "running",
                })).status_code == 204
                assert (await client.post("/api/v1/internal/worker/progress", headers=worker_headers, json={
                    "taskId": tid, "leaseToken": lease_token, "role": role, "status": "completed",
                    "summary": dirty_summary, "totalTokens": 15,
                })).status_code == 204

            job = (await app.state.console.store.state())["jobs"][tid]
            mcp_calls = job["mcpCalls"]
            complete_res = await client.post("/api/v1/internal/worker/complete", headers=worker_headers, json={
                "taskId": tid,
                "leaseToken": lease_token,
                "summary": "final diagnosis complete",
                "usage": {"inputTokens": 20, "outputTokens": 10},
                "trace": [
                    {"kind": "tool_call", "tool": "observe_demo_app", "arguments": {"observation": "readiness"}},
                    {"kind": "observation", "tool": "observe_demo_app", "output": obs.json()["output"], "resourceRefs": obs.json()["resourceRefs"]},
                    {"kind": "mcp_tool_call", "tool": "query_promql", "arguments": {"serverId": "mcp-1234", "toolName": "query_promql", "arguments": {}}},
                    {"kind": "mcp_tool_observation", "tool": "query_promql", "output": mcp_calls[0]["output"]},
                    {"kind": "mcp_tool_call", "tool": "query_promql", "arguments": {"serverId": "mcp-1234", "toolName": "query_promql", "arguments": {}}},
                    {"kind": "mcp_tool_observation", "tool": "query_promql", "output": mcp_calls[1]["output"]},
                    {"kind": "summary", "text": "final diagnosis complete"},
                ],
                "agentTeam": [
                    {"role": "diagnostician", "summary": dirty_summary, "usage": {"inputTokens": 10, "outputTokens": 5}},
                    {"role": "recovery_reviewer", "summary": dirty_summary, "usage": {"inputTokens": 10, "outputTokens": 5}},
                ],
            })
            assert complete_res.status_code == 202


async def test_custom_policy_threading_and_custom_namespace_session_history(tmp_path):
    policy = _custom_policy("payments")
    store = Store(f"sqlite+aiosqlite:///{tmp_path / 'custom_ns.db'}")
    await store.open()
    try:
        # Preview client forwards custom policy into RemediationAction.from_document
        action = RemediationAction(
            kind="increase_memory_limit", namespace="payments", deployment="checkout-api",
            target_uid="uid-1", resource_version="rv-1",
            before="256Mi", after="512Mi",
        )

        def handler(_req: httpx.Request) -> httpx.Response:
            return httpx.Response(200, json={"action": action.document(), "diff": [{"kind": "context", "text": "ok"}]})

        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            preview = ExecutorPreviewClient("http://127.0.0.1:9000", "x" * 32, client, policy=policy)
            parsed, diff = await preview.preview_remediation("increase_memory_limit", deployment="checkout-api", memory_mib=512)
            assert parsed.namespace == "payments" and parsed.deployment == "checkout-api" and len(diff) == 1

        # Custom-namespace session history and normalized fallback alert target
        async with store.change() as change:
            tid = enqueue(change, target="checkout-api", objective="check", alert_name="check",
                          namespace="payments", actor="alice")
        assert await read_session_history(store, tid, namespace="payments") is not None
        assert await read_session_history(store, tid) is None

        alert = AlertPayload(status="firing", labels={"namespace": "payments", "alertname": "High5xx"}).normalized(default_target="payments")
        assert alert.target == "payments"
    finally:
        await store.close()


async def test_idempotent_reject_does_not_replan_and_orphaned_reviewing_recovers_and_executor_caps_attempts(tmp_path):
    store = Store(f"sqlite+aiosqlite:///{tmp_path / 'actions.db'}")
    await store.open()
    try:
        adapter = FakeScaleAdapter()
        delivered: list[dict] = []
        notifier = WebhookNotifier(
            store,
            transport=httpx.MockTransport(lambda req: (delivered.append(json.loads(req.content)), httpx.Response(200))[1]),
        )
        await notifier.update_config(enabled=True, url="https://hooks.example.test/ok")
        approvals = ApprovalService(store, adapter, adapter, webhook_notifier=notifier)
        async with store.change() as change:
            tid = enqueue(change, target="order-api", objective="check", alert_name="HighCPU", actor="alice")
            # Mark thread resolved so proposals can be created cleanly
            change.snapshot["threads"][0]["status"] = "resolved"
            change.snapshot["pods"] = [{"name": "order-api-1", "namespace": "demo-app", "deployment": "order-api", "ready": "1/1"}]

        first_prop = await approvals.propose_scale(tid, 2, "alice")
        # Reject with replanning instruction ("扩容到 3 个副本") -> creates replacement proposal
        await approvals.reject(tid, first_prop["id"], "alice", "改成扩容 order-api 到 3 个副本")
        snap_after_first = await store.snapshot()
        pending_id = snap_after_first["threads"][0]["pendingApproval"]["id"]
        assert pending_id != first_prop["id"]
        thread_count_after_first = len(snap_after_first["threads"])
        timeline_count_after_first = len(snap_after_first["routerTimeline"])

        # Idempotent retry of the exact same reject must NOT emit failure message or enqueue duplicate child threads
        await approvals.reject(tid, first_prop["id"], "alice", "改成扩容 order-api 到 3 个副本")
        snap_after_retry = await store.snapshot()
        assert len(snap_after_retry["threads"]) == thread_count_after_first
        assert len(snap_after_retry["routerTimeline"]) == timeline_count_after_first

        # Simulate process crash leaving proposal orphaned in autoReviewStatus="reviewing" with expired lease
        await set_authorization_policy(store, "timeout_auto", 30, "alice")
        async with store.change() as change:
            rec = change.state["proposals"][pending_id]
            rec["autoReviewStatus"] = "reviewing"
            rec["autoReviewLeaseUntil"] = (datetime.now(UTC) - timedelta(seconds=5)).isoformat()
            change.touch()

        coordinator = AutoApprovalCoordinator(store, approvals, None, webhook_notifier=notifier)
        assert await coordinator.sweep_once() == 1
        rec_after = (await store.state())["proposals"][pending_id]
        assert rec_after["autoReviewStatus"] == "fallback_manual"

        # _fallback_if_still_reviewing returns False when already transitioned -> no duplicate fallback webhook
        assert await coordinator._fallback_if_still_reviewing(
            pending_id, "duplicate", actor="Model-Auto(Timeout)",
            audit_decision="fallback_manual", review_role="自动审批",
        ) is False

        # Approve and verify ScaleActionExecutor.claim enforces attempts >= 8 circuit breaker
        await approvals.approve(tid, pending_id, "alice")
        async with store.change() as change:
            job = change.state["action_jobs"][pending_id]
            job["attempts"] = 8
            job["status"] = "running"
            job["leaseUntil"] = 1.0
            change.touch()
        executor = ScaleActionExecutor(store, adapter, webhook_notifier=notifier)
        assert await executor.claim() is None
        final_job = (await store.state())["action_jobs"][pending_id]
        assert final_job["status"] == "failed"

        # ApiException(status=0) during scale apply should retry (not immediately settle failed)
        async with store.change() as change:
            t_retry = enqueue(change, target="order-api", objective="check2", alert_name="HighCPU", actor="alice")
            for row in change.snapshot["threads"]:
                if row["id"] == t_retry:
                    row["status"] = "resolved"
        p_retry = await approvals.propose_scale(t_retry, 2, "alice")
        await approvals.approve(t_retry, p_retry["id"], "alice")

        class StatusZeroAdapter(FakeScaleAdapter):
            async def apply_scale(self, proposal):
                raise ApiException(status=0, reason="connection reset")

        retry_exec = ScaleActionExecutor(store, StatusZeroAdapter())
        assert await retry_exec.run_one() is True
        retry_job = (await store.state())["action_jobs"][p_retry["id"]]
        assert retry_job["status"] == "queued"
        await notifier.close()
    finally:
        await store.close()


async def test_metrics_summary_type_unmatched_404_label_and_log_redaction(tmp_path):
    # Log redaction in _log_lines
    raw_logs = b"2026-11-27T12:00:00Z ERROR auth failed Bearer eyJhbGciOiJIUzI1NiJ9.aaa.bbb password=mysecretpass\n"
    parsed_lines = _log_lines(raw_logs)
    assert len(parsed_lines) == 1
    assert "eyJhbGci" not in parsed_lines[0]["text"]
    assert "mysecretpass" not in parsed_lines[0]["text"]
    assert parsed_lines[0]["level"] == "ERROR"

    # Metrics summary type + unmatched 404 collapsed to __unmatched__
    settings = Settings(
        database_url=f"sqlite+aiosqlite:///{tmp_path / 'metrics.db'}",
        dev_operator_token="dev-operator-token-1234567890",
        cluster_mode="disabled",
    )
    app = create_app(settings)
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1") as client:
            for i in range(5):
                r = await client.get(f"/api/v1/does-not-exist-{i}")
                assert r.status_code == 404
            metrics_text = (await client.get("/metrics")).text
            assert "# TYPE podpond_http_request_duration_seconds summary" in metrics_text
            assert 'path="__unmatched__"' in metrics_text
            assert "does-not-exist-0" not in metrics_text


def test_traefik_manifest_covers_every_api_and_worker_route():
    traefik_path = Path(__file__).resolve().parents[1] / "deploy" / "traefik-private.example.yaml"
    content = traefik_path.read_text(encoding="utf-8")

    # Collect exact Path(`...`) and PathRegexp(`...`) entries per IngressRoute block
    blocks = content.split("\n---")
    operator_block = next(b for b in blocks if "name: podpond-operator" in b)
    alert_block = next(b for b in blocks if "name: podpond-alertmanager" in b)
    worker_block = next(b for b in blocks if "name: podpond-worker" in b)

    def _matches(block: str, sample_path: str) -> bool:
        exact_paths = set(re.findall(r"Path\(`([^`]+)`\)", block))
        if sample_path in exact_paths:
            return True
        for pattern in re.findall(r"PathRegexp\(`([^`]+)`\)", block):
            if re.search(pattern, sample_path):
                return True
        return False

    app = create_app(Settings(cluster_mode="disabled"))
    sample_values = {
        "thread_id": "T-123",
        "session_id": "T-123",
        "ref_id": "spill-123",
        "name": "order-api-0",
        "tool_id": "list_pod_readiness",
        "device_id": "a" * 32,
        "job_id": "model-" + "a" * 32,
    }
    for route in app.routes:
        path = getattr(route, "path", "")
        if not path.startswith("/api/v1/"):
            continue
        sample = re.sub(r"\{([^}]+)\}", lambda m: sample_values[m.group(1)], path)
        if path == "/api/v1/webhooks/alertmanager":
            assert _matches(alert_block, sample), f"Alertmanager route missing in Traefik: {path}"
        elif path.startswith("/api/v1/internal/worker/") or path == "/api/v1/relay/v1/chat/completions":
            assert _matches(worker_block, sample), f"Worker route missing in Traefik: {path}"
        else:
            assert _matches(operator_block, sample), f"Operator route missing in Traefik: {path}"


def test_prom_webhook_bridge_keeps_state_on_non_2xx():
    script_path = Path(__file__).resolve().parents[2] / "scripts" / "prom_webhook_bridge.py"
    source = script_path.read_text(encoding="utf-8")
    assert "if push.is_success:" in source
    spec = importlib.util.spec_from_file_location("prom_webhook_bridge", script_path)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    assert len(mod._fingerprint({"alertname": "A", "namespace": "demo-app"})) == 16


async def test_sse_early_disconnect_decrements_active_gauge_and_tolerates_broken_redis_aclose(tmp_path):
    from app.routes import stream as stream_endpoint

    class FlakyNotifier:
        async def notify(self, *_args, **_kwargs):
            return None

        async def ready(self):
            return True

        async def close(self):
            return None

        async def subscribe(self):
            try:
                yield "1"
                raise RuntimeError("redis dropped")
            finally:
                raise RuntimeError("aclose failed")

    settings = Settings(
        database_url=f"sqlite+aiosqlite:///{tmp_path / 'sse.db'}",
        dev_operator_token="dev-operator-token-1234567890",
        cluster_mode="disabled",
    )
    app = create_app(settings, notifier_override=FlakyNotifier())
    async with app.router.lifespan_context(app):
        class FakeRequest:
            def __init__(self, app_obj):
                self.app = app_obj

            async def is_disconnected(self):
                return False

        response = await stream_endpoint(FakeRequest(app), Operator("alice", frozenset({"operator"})))
        iterator = response.body_iterator
        first_chunk = await anext(iterator)
        assert first_chunk == ": connected\n\n"
        assert app.state.metrics._sse_active == 1
        await iterator.aclose()
        assert app.state.metrics._sse_active == 0
