import asyncio
import json

import httpx
import pytest
from fastapi import FastAPI

from app.action_routes import router as action_router
from app.actions import ApprovalService, ScaleActionExecutor, set_authorization_policy
from app.auth import Operator, require_operator
from app.auto_approval import AutoApprovalCoordinator
from app.console import Console
from app.notifications import (
    WebhookNotifier,
    format_webhook_payload,
    mask_webhook_url,
    validate_webhook_url,
)
from app.routes import router as console_router
from app.store import Store
from test_actions import FakeScaleAdapter


def test_webhook_url_validation_masking_and_channel_formats():
    assert validate_webhook_url("https://open.feishu.cn/open-apis/bot/v2/hook/abcdef123456")
    assert validate_webhook_url("http://127.0.0.1:9999/hook")
    with pytest.raises(ValueError):
        validate_webhook_url("http://10.0.0.8:9999/hook")
    with pytest.raises(ValueError):
        validate_webhook_url("https://user:pass@example.com/hook")

    masked = mask_webhook_url("https://open.feishu.cn/open-apis/bot/v2/hook/secret9876")
    assert "secret9876" not in masked and masked.endswith("9876")

    feishu = format_webhook_payload(
        "pending_proposal", "需要审批", "扩容至 2 副本",
        webhook_url="https://open.feishu.cn/open-apis/bot/v2/hook/xyz",
    )
    assert feishu["msg_type"] == "text" and "需要审批" in feishu["content"]["text"]

    ding = format_webhook_payload(
        "auto_approved", "自动批准", "满足条件",
        webhook_url="https://oapi.dingtalk.com/robot/send?access_token=abc",
    )
    assert ding["msgtype"] == "text" and "自动批准" in ding["text"]["content"]


async def test_webhook_settings_lifecycle_notifications_and_live_benchmark(tmp_path):
    delivered: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        delivered.append(json.loads(request.content.decode("utf-8")))
        return httpx.Response(200, json={"ok": True})

    store = Store(f"sqlite+aiosqlite:///{tmp_path / 'step3.db'}")
    await store.open()
    notifier = WebhookNotifier(store, transport=httpx.MockTransport(handler))
    adapter = FakeScaleAdapter()

    class StubRelay:
        async def online(self, **_):
            return True

        async def queue(self, _payload):
            return "job-1"

        async def result(self, _job_id):
            return {"choices": [{"message": {"content": '{"decision":"approve","reason":"安全扩容至2副本"}'}}]}

    approvals = ApprovalService(store, adapter, adapter, webhook_notifier=notifier)
    coordinator = AutoApprovalCoordinator(store, approvals, StubRelay(), webhook_notifier=notifier)
    approvals.set_on_proposal_persisted(coordinator.notify_proposal)
    executor = ScaleActionExecutor(store, adapter, webhook_notifier=notifier)

    app = FastAPI()
    app.dependency_overrides[require_operator] = lambda: Operator("sre-lead", frozenset({"operator"}))
    app.state.console = Console(store)
    app.state.approvals = approvals
    app.state.auto_approval = coordinator
    app.state.webhook_notifier = notifier
    app.include_router(console_router, prefix="/api/v1")
    app.include_router(action_router, prefix="/api/v1")

    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            saved = await client.post("/api/v1/notifications/webhook", json={
                "enabled": True,
                "url": "https://hooks.example.test/services/secret1234",
                "events": ["pending_proposal", "auto_approved", "execution_completed"],
            })
            assert saved.status_code == 200
            body = saved.json()
            assert body["configured"] is True and body["enabled"] is True
            assert "secret1234" not in body["maskedUrl"] and body["maskedUrl"].endswith("1234")

            # Public GET /snapshot must never leak raw URL, only masked settings.
            snap = (await client.get("/api/v1/console/snapshot")).json()
            assert "secret1234" not in json.dumps(snap)
            assert snap["notificationSettings"]["maskedUrl"] == body["maskedUrl"]

            tested = await client.post("/api/v1/notifications/webhook/test")
            assert tested.status_code == 200 and tested.json()["ok"] is True

            await set_authorization_policy(store, "full_auto", 30, "sre-lead")
            async with store.change() as change:
                change.snapshot["threads"].append({
                    "id": "T-live", "namespace": "demo-app", "target": "order-api",
                    "workerId": "Worker-01", "alertName": "HighCPU", "status": "resolved",
                    "pendingApproval": None, "steps": [], "durationMs": 420, "totalTokens": 350,
                    "createdAt": "2026-11-27T12:00:00.000+00:00",
                    "metricsProfile": {"cpuSeries": [], "memorySeries": [], "errorSeries": [], "labels": [], "limitMi": 0},
                })
                change.snapshot["rawAlertCount"] = 10
                change.snapshot["suppressedCount"] = 7
                change.snapshot["suppressedAlerts"] = [{"rule": "duplicate"}] * 7
                change.touch()

            await approvals.propose_scale("T-live", 2, "sre-lead")
            assert await coordinator.sweep_once() == 1
            assert await executor.run_one()
            await asyncio.sleep(0.05)

            events_sent = [item["event"] for item in delivered]
            assert "webhook_test" in events_sent
            assert "pending_proposal" in events_sent
            assert "auto_approved" in events_sent
            assert "execution_completed" in events_sent

            live = (await client.get("/api/v1/benchmark/live")).json()
            snap_after = (await client.get("/api/v1/console/snapshot")).json()
            recorded_duration = float(snap_after["threads"][0]["durationMs"])
            assert recorded_duration >= 420.0
            assert live["summary"]["rawAlertCount"] == 10
            assert live["summary"]["suppressedCount"] == 7
            assert live["summary"]["filterRatePct"] == 70.0
            assert live["summary"]["totalTokens"] == 350
            assert live["latency"]["p50Ms"] == round(recorded_duration, 1)
            assert live["suppressionByRule"] == {"duplicate": 7}
            assert len(live["latency"]["recentSamples"]) == 1
    finally:
        await notifier.close()
        await store.close()
