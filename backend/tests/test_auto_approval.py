"""Tests for 3-tier authorization policy, model-backed auto-approval, and kubeconfig executor wiring."""

from __future__ import annotations

import asyncio
import json
from datetime import UTC, datetime, timedelta

import pytest
import yaml

from app.actions import (
    ApprovalService,
    InClusterScaleExecutorAdapter,
    ScaleActionExecutor,
    set_authorization_policy,
)
from app.auto_approval import (
    AutoApprovalCoordinator,
    build_auto_review_payload,
    parse_auto_review_response,
)
from app.config import Settings
from app.executor import create_executor_app
from app.main import create_app
from app.remediation import InClusterRemediationAdapter
from app.store import Store
from test_actions import FakeScaleAdapter
from test_console_api import OPERATOR, client_for, config


class FakeRelay:
    def __init__(self, *, online: bool = True, content: str | Exception = "", hold_hook=None):
        self._online = online
        self._content = content
        self._hold_hook = hold_hook
        self.queued_payloads: list[dict] = []

    async def online(self, *, team_scope: bool = False, drilldown_scope: bool = False) -> bool:
        return self._online

    async def queue(self, payload: dict) -> str:
        self.queued_payloads.append(payload)
        return f"relay-job-{len(self.queued_payloads)}"

    async def result(self, ident: str) -> dict | None:
        if self._hold_hook is not None:
            await self._hold_hook()
        if isinstance(self._content, Exception):
            raise self._content
        if not self._content:
            return None
        return {
            "choices": [{"message": {"role": "assistant", "content": self._content}, "finish_reason": "stop"}],
            "usage": {"prompt_tokens": 20, "completion_tokens": 12},
        }


async def _seed_pending_scale_thread(app_or_store, target_replicas: int = 2):
    store = app_or_store.store if hasattr(app_or_store, "store") else app_or_store
    async with store.change() as change:
        thread = {
            "id": "T-auto",
            "namespace": "demo-app",
            "target": "order-api",
            "workerId": "Worker-01",
            "alertName": "HighCPU",
            "severity": "warning",
            "status": "resolved",
            "pendingApproval": None,
            "steps": [
                {
                    "id": "step-obs",
                    "role": "Worker-01",
                    "roleType": "worker",
                    "timestamp": "2026-11-26T12:00:00Z",
                    "latencyMs": 100,
                    "tokens": 50,
                    "thinking": "CPU 使用率达到 92%，当前仅有 1 个副本。",
                }
            ],
            "routerResult": "order-api CPU 持续偏高，建议扩容至 2 个副本。",
            "durationMs": 100,
            "totalTokens": 50,
            "metricsProfile": {"cpuSeries": [92], "memorySeries": [48], "errorSeries": [0], "labels": ["now"], "limitMi": 128},
        }
        change.snapshot["threads"].append(thread)
        change.emit("thread.updated", thread, "T-auto")


def test_parse_auto_review_response_supports_plain_and_fenced_json():
    decision, reason = parse_auto_review_response('```json\n{"decision":"approve","reason":"证据充分"}\n```')
    assert (decision, reason) == ("approve", "证据充分")
    decision2, reason2 = parse_auto_review_response('前置说明 {"decision": "reject", "reason": "暂缺乏指标证据"}')
    assert (decision2, reason2) == ("reject", "暂缺乏指标证据")
    with pytest.raises(ValueError):
        parse_auto_review_response('{"decision": "maybe", "reason": "unsure"}')
    with pytest.raises(ValueError):
        parse_auto_review_response('{"decision": "approve", "reason": "  "}')


async def test_authorization_policy_api_persists_and_reconciles_pending_proposals(tmp_path):
    app = create_app(config(tmp_path))
    async with client_for(app) as client:
        snap = (await client.get("console/snapshot", headers=OPERATOR)).json()
        assert snap["authorizationPolicy"] == {"mode": "manual", "timeoutSeconds": 60}
        assert (await client.get("policy/authorization", headers=OPERATOR)).json() == {
            "mode": "manual", "timeoutSeconds": 60,
        }

        assert (await client.post("policy/authorization", headers=OPERATOR, json={"mode": "invalid"})).status_code == 422
        assert (await client.post(
            "policy/authorization", headers=OPERATOR, json={"mode": "timeout_auto", "timeoutSeconds": 5},
        )).status_code == 422
        assert (await client.post(
            "policy/authorization", headers=OPERATOR, json={"mode": "timeout_auto", "timeoutSeconds": True},
        )).status_code == 422

        updated = await client.post(
            "policy/authorization", headers=OPERATOR, json={"mode": "timeout_auto", "timeoutSeconds": 45},
        )
        assert updated.status_code == 200
        assert updated.json() == {"mode": "timeout_auto", "timeoutSeconds": 45}
        new_snap = (await client.get("console/snapshot", headers=OPERATOR)).json()
        assert new_snap["authorizationPolicy"] == {"mode": "timeout_auto", "timeoutSeconds": 45}
        assert new_snap["auditLogs"][0]["tool"] == "authorization_policy"
        assert new_snap["auditLogs"][0]["decision"] == "timeout_auto"
        events = await app.state.console.store.events_after(0)
        assert any(evt["type"] == "policy.updated" and evt["payload"]["mode"] == "timeout_auto" for evt in events)


async def test_timeout_auto_countdown_hold_fallback_and_model_approval(tmp_path):
    store_app = create_app(config(tmp_path))
    async with client_for(store_app) as client:
        store = store_app.state.console.store
        adapter = FakeScaleAdapter()
        approvals = ApprovalService(store, adapter, adapter)
        executor = ScaleActionExecutor(store, adapter)
        store_app.state.approvals = approvals
        await _seed_pending_scale_thread(store)

        await set_authorization_policy(store, "timeout_auto", 30, "operator-1")
        proposal = await approvals.propose_scale("T-auto", 2, "operator-1")
        assert proposal["reviewPolicy"] == "timeout_auto"
        assert proposal["autoReviewStatus"] == "scheduled"

        # Before timeout elapses, coordinator must not trigger early.
        relay = FakeRelay(online=True, content='{"decision":"approve","reason":"CPU 负载高，扩容至 2 副本合理"}')
        coordinator = AutoApprovalCoordinator(store, approvals, relay)
        assert await coordinator.sweep_once() == 0
        assert relay.queued_payloads == []

        # Operator locks the pending proposal as manual-only; timeout sweep must skip it.
        held = await client.post(
            "threads/T-auto/hold-approval", headers=OPERATOR, json={"proposalId": proposal["id"]},
        )
        assert held.status_code == 200
        assert held.json()["autoReviewStatus"] == "locked_manual"
        async with store.change() as change:
            change.state["proposals"][proposal["id"]]["autoReviewAt"] = (
                datetime.now(UTC) - timedelta(seconds=5)
            ).isoformat(timespec="milliseconds")
            change.touch()
        assert await coordinator.sweep_once() == 0
        await client.post(
            "threads/T-auto/reject", headers=OPERATOR,
            json={"proposalId": proposal["id"], "instruction": "保留镜像，将副本调整至3个副本"},
        )

        # Next proposal: timeout arrives while relay is offline -> safely fall back to manual.
        proposal2 = (await store.snapshot())["threads"][0]["pendingApproval"]
        assert proposal2["autoReviewStatus"] == "scheduled"
        async with store.change() as change:
            change.state["proposals"][proposal2["id"]]["autoReviewAt"] = (
                datetime.now(UTC) - timedelta(seconds=5)
            ).isoformat(timespec="milliseconds")
            change.touch()
        offline_coordinator = AutoApprovalCoordinator(store, approvals, FakeRelay(online=False))
        assert await offline_coordinator.sweep_once() == 1
        snap = await store.snapshot()
        assert snap["threads"][0]["pendingApproval"]["autoReviewStatus"] == "fallback_manual"
        assert snap["threads"][0]["steps"][-1]["roleType"] == "guardrail"
        assert snap["auditLogs"][0]["decision"] == "fallback_manual"
        await approvals.reject("T-auto", proposal2["id"], "operator-1", "保留镜像，将副本调整至2个副本")

        # Next proposal: timeout arrives with relay online & approving -> auto-approved and executed!
        proposal3 = (await store.snapshot())["threads"][0]["pendingApproval"]
        async with store.change() as change:
            change.state["proposals"][proposal3["id"]]["autoReviewAt"] = (
                datetime.now(UTC) - timedelta(seconds=5)
            ).isoformat(timespec="milliseconds")
            change.touch()
        assert await coordinator.sweep_once() == 1
        assert len(relay.queued_payloads) == 1
        assert "tools" not in relay.queued_payloads[0]
        assert await executor.run_one()
        assert adapter.target.replicas == 2
        final_snap = await store.snapshot()
        final_thread = final_snap["threads"][0]
        assert final_thread["status"] == "resolved"
        assert [step["roleType"] for step in final_thread["steps"][-2:]] == ["guardrail", "verify"]
        assert any(
            row["actor"] == "Model-Auto(Timeout)" and row["decision"] == "approved"
            for row in final_snap["auditLogs"]
        )


async def test_full_auto_model_reject_falls_back_and_hold_race_blocks_late_approval(tmp_path):
    app = create_app(config(tmp_path))
    async with client_for(app):
        store = app.state.console.store
        adapter = FakeScaleAdapter()
        approvals = ApprovalService(store, adapter, adapter)
        executor = ScaleActionExecutor(store, adapter)
        await _seed_pending_scale_thread(store)
        await set_authorization_policy(store, "full_auto", 60, "operator-1")

        # 1. Model rejects -> stays pending with fallback_manual and guardrail trace.
        p1 = await approvals.propose_scale("T-auto", 2, "operator-1")
        assert p1["reviewPolicy"] == "full_auto"
        assert p1["autoReviewStatus"] == "scheduled"
        reject_relay = FakeRelay(online=True, content='{"decision":"reject","reason":"需要先确认 Redis 上游依赖"}')
        c1 = AutoApprovalCoordinator(store, approvals, reject_relay)
        assert await c1.sweep_once() == 1
        snap = await store.snapshot()
        assert snap["threads"][0]["status"] == "pending_approval"
        assert snap["threads"][0]["pendingApproval"]["autoReviewStatus"] == "fallback_manual"
        assert "需要先确认 Redis 上游依赖" in snap["threads"][0]["pendingApproval"]["autoReviewReason"]
        assert snap["auditLogs"][0]["decision"] == "auto_rejected_fallback"
        assert not await executor.run_one()

        # Reset proposal for race-condition test: operator holds while model inference is in-flight.
        await approvals.reject("T-auto", p1["id"], "operator-1", "保留镜像，将副本调整至3个副本")
        p2 = (await store.snapshot())["threads"][0]["pendingApproval"]

        async def operator_holds_midflight():
            await approvals.hold_auto_review("T-auto", p2["id"], "operator-1")

        race_relay = FakeRelay(
            online=True,
            content='{"decision":"approve","reason":"安全通过"}',
            hold_hook=operator_holds_midflight,
        )
        c2 = AutoApprovalCoordinator(store, approvals, race_relay)
        assert await c2.sweep_once() == 1
        snap_after_race = await store.snapshot()
        assert snap_after_race["threads"][0]["status"] == "pending_approval"
        assert snap_after_race["threads"][0]["pendingApproval"]["autoReviewStatus"] == "locked_manual"
        assert adapter.applies == 0

        # Switching back to manual clears any pending scheduled auto-review immediately.
        await set_authorization_policy(store, "manual", 60, "operator-1")
        snap_manual = await store.snapshot()
        assert snap_manual["authorizationPolicy"]["mode"] == "manual"
        # Locked proposal keeps locked_manual; new proposal gets manual.
        await approvals.reject("T-auto", p2["id"], "operator-1", "保留镜像，将副本调整至2个副本")
        p3 = (await store.snapshot())["threads"][0]["pendingApproval"]
        assert p3["autoReviewStatus"] == "manual"


async def test_executor_kubeconfig_mode_loads_adapters_in_non_production(tmp_path, monkeypatch):
    kubeconfig = tmp_path / "kubeconfig.yaml"
    kubeconfig.write_text(
        yaml.safe_dump(
            {
                "apiVersion": "v1",
                "kind": "Config",
                "current-context": "podpond-local",
                "clusters": [{"name": "local", "cluster": {"server": "https://127.0.0.1:6443"}}],
                "contexts": [{"name": "podpond-local", "context": {"cluster": "local", "user": "local"}}],
                "users": [{"name": "local", "user": {"token": "dev-token"}}],
            }
        ),
        encoding="utf-8",
    )
    scale_adapter = InClusterScaleExecutorAdapter.from_kubeconfig(kubeconfig, "podpond-local")
    remediation_adapter = InClusterRemediationAdapter.from_kubeconfig(kubeconfig, "podpond-local")
    assert scale_adapter._apps.api_client.configuration.host == "https://127.0.0.1:6443"
    assert remediation_adapter._apps.api_client.configuration.host == "https://127.0.0.1:6443"

    store = Store(f"sqlite+aiosqlite:///{tmp_path / 'exec.db'}")
    await store.open()
    try:
        monkeypatch.setenv("PODPOND_EXECUTOR_CLUSTER_MODE", "kubeconfig")
        monkeypatch.setenv("PODPOND_ENVIRONMENT", "development")
        monkeypatch.setenv("PODPOND_KUBECONFIG_PATH", str(kubeconfig))
        monkeypatch.setenv("PODPOND_KUBECONFIG_CONTEXT", "podpond-local")
        app = create_executor_app(store=store, token="x" * 32)
        async with app.router.lifespan_context(app):
            assert app.state.adapter._apps.api_client.configuration.host == "https://127.0.0.1:6443"
            assert app.state.remediation_adapter._apps.api_client.configuration.host == "https://127.0.0.1:6443"

        monkeypatch.setenv("PODPOND_ENVIRONMENT", "production")
        prod_app = create_executor_app(store=store, token="x" * 32)
        with pytest.raises(RuntimeError, match="Production executor requires in-cluster"):
            async with prod_app.router.lifespan_context(prod_app):
                pass
    finally:
        await store.close()


def test_build_auto_review_payload_includes_diff_and_excludes_tools():
    thread = {
        "id": "T-1",
        "alertName": "HighCPU",
        "severity": "critical",
        "namespace": "demo-app",
        "target": "order-api",
        "objective": "检查扩容是否安全",
        "routerResult": "CPU 持续飙升",
        "steps": [],
        "pendingApproval": {
            "id": "proposal-1",
            "title": "将 order-api 扩容到 2 个副本",
            "toolName": "k8s_scale_deployment",
            "resolutionType": "scale",
            "targetResource": "deployment/order-api",
            "reason": "提升吞吐",
        },
    }
    record = {"id": "proposal-1", "actor": "operator-1", "yamlDiff": [{"kind": "add", "text": "replicas: 2"}]}
    payload = build_auto_review_payload(
        thread, record, "full_auto", operator_requests=["请将 order-api 扩容到 2 个副本"],
    )
    assert "tools" not in payload
    parsed_ctx = json.loads(payload["messages"][1]["content"].split("\n", 1)[1])
    assert parsed_ctx["reviewMode"] == "full_auto"
    assert parsed_ctx["operatorRequests"] == ["请将 order-api 扩容到 2 个副本"]
    assert parsed_ctx["proposal"]["initiatedByOperator"] is True

    worker_payload = build_auto_review_payload(
        thread, {"id": "proposal-2", "actor": "PodPond/Norma-1", "yamlDiff": []}, "timeout_auto",
    )
    worker_ctx = json.loads(worker_payload["messages"][1]["content"].split("\n", 1)[1])
    assert worker_ctx["proposal"]["initiatedByOperator"] is False
