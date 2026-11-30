"""Asynchronous outbound notification webhook dispatcher for PodPond lifecycle events."""

from __future__ import annotations

import asyncio
from ipaddress import ip_address
import logging
from time import monotonic
from typing import Any
from urllib.parse import urlsplit

import httpx

from app.relay import clean_text
from app.store import Store, timestamp

logger = logging.getLogger(__name__)

SUPPORTED_NOTIFY_EVENTS = (
    "pending_proposal",
    "auto_approved",
    "auto_rejected_fallback",
    "execution_completed",
)
_LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})


def validate_webhook_url(raw_url: str) -> str:
    value = raw_url.strip()
    if not value or len(value) > 1024 or any(c.isspace() or ord(c) < 32 for c in value):
        raise ValueError("Invalid notification webhook URL")
    parsed = urlsplit(value)
    host = (parsed.hostname or "").lower()
    if not host or parsed.username or parsed.password or parsed.fragment:
        raise ValueError("Notification webhook URL must not contain credentials or fragments")
    is_loopback = host in _LOOPBACK_HOSTS
    if not is_loopback:
        try:
            is_loopback = ip_address(host).is_loopback
        except ValueError:
            pass
    if parsed.scheme != "https" and not (parsed.scheme == "http" and is_loopback):
        raise ValueError("Notification webhook requires HTTPS or a loopback HTTP endpoint")
    return value


def mask_webhook_url(raw_url: str) -> str:
    if not raw_url:
        return ""
    parsed = urlsplit(raw_url)
    path = parsed.path or ""
    if len(path) > 10:
        path = f"{path[:6]}...{path[-4:]}"
    return f"{parsed.scheme}://{parsed.netloc}{path}"


def format_webhook_payload(
    event: str,
    title: str,
    summary: str,
    *,
    target: str = "",
    thread_id: str = "",
    proposal_id: str = "",
    mode: str = "",
    webhook_url: str = "",
) -> dict[str, Any]:
    clean_title = clean_text(title, 200)
    clean_summary = clean_text(summary, 1000)
    lines = [f"[PodPond] {clean_title}", clean_summary]
    if target:
        lines.append(f"目标工作负载: {target}")
    if thread_id:
        lines.append(f"诊断事务: {thread_id}")
    if proposal_id:
        lines.append(f"审批提案: {proposal_id}")
    if mode:
        lines.append(f"权限模式: {mode}")
    text_body = "\n".join(line for line in lines if line)

    payload: dict[str, Any] = {
        "event": event,
        "title": clean_title,
        "summary": clean_summary,
        "target": target,
        "threadId": thread_id,
        "proposalId": proposal_id,
        "mode": mode,
        "timestamp": timestamp(),
        "text": text_body,
    }
    host = (urlsplit(webhook_url).hostname or "").lower()
    if "feishu.cn" in host or "larksuite.com" in host:
        payload["msg_type"] = "text"
        payload["content"] = {"text": text_body}
    elif "dingtalk.com" in host or "weixin.qq.com" in host:
        payload["msgtype"] = "text"
        payload["text"] = {"content": text_body}
    return payload


class WebhookNotifier:
    """Delivers non-blocking notification alerts for configured lifecycle events."""

    def __init__(
        self,
        store: Store,
        *,
        default_url: str = "",
        verify: Any = True,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self.store = store
        self.default_url = validate_webhook_url(default_url) if default_url else ""
        self.verify = verify
        self.transport = transport
        self._tasks: set[asyncio.Task[None]] = set()

    async def public_config(self) -> dict[str, Any]:
        state = await self.store.state()
        saved = state.get("notificationWebhook") or {}
        url = str(saved.get("url") or self.default_url or "")
        events = [e for e in (saved.get("events") or SUPPORTED_NOTIFY_EVENTS) if e in SUPPORTED_NOTIFY_EVENTS]
        if not events:
            events = list(SUPPORTED_NOTIFY_EVENTS)
        enabled = bool(saved.get("enabled", bool(url))) if saved else bool(url)
        return {
            "configured": bool(url),
            "enabled": bool(url) and enabled,
            "maskedUrl": mask_webhook_url(url),
            "events": events,
            "usingEnvDefault": bool(self.default_url and not saved.get("url")),
        }

    async def update_config(
        self,
        *,
        enabled: bool,
        url: str | None = None,
        events: list[str] | None = None,
        clear_url: bool = False,
    ) -> dict[str, Any]:
        selected_events = [e for e in (events or list(SUPPORTED_NOTIFY_EVENTS)) if e in SUPPORTED_NOTIFY_EVENTS]
        if not selected_events:
            selected_events = list(SUPPORTED_NOTIFY_EVENTS)
        validated_url = validate_webhook_url(url) if (url is not None and url.strip()) else None
        async with self.store.change() as change:
            prev = change.state.get("notificationWebhook") or {}
            next_url = "" if clear_url else (validated_url if validated_url is not None else str(prev.get("url") or ""))
            effective_url = next_url or ("" if clear_url else self.default_url)
            record = {
                "url": next_url,
                "enabled": bool(enabled and effective_url),
                "events": selected_events,
                "updatedAt": timestamp(),
            }
            change.state["notificationWebhook"] = record
            public = {
                "configured": bool(effective_url),
                "enabled": bool(effective_url and enabled),
                "maskedUrl": mask_webhook_url(effective_url),
                "events": selected_events,
                "usingEnvDefault": bool(self.default_url and not next_url and not clear_url),
            }
            change.snapshot["notificationSettings"] = public
            change.emit("policy.updated", {"notificationSettings": public})
        return public

    async def _post(self, url: str, payload: dict[str, Any]) -> tuple[bool, int, int, str]:
        started = monotonic()
        last_status = 0
        last_detail = ""
        for attempt in range(2):
            try:
                async with httpx.AsyncClient(
                    timeout=5.0,
                    trust_env=False,
                    verify=self.verify,
                    transport=self.transport,
                ) as client:
                    response = await client.post(url, json=payload, follow_redirects=False)
                last_status = response.status_code
                if 200 <= response.status_code < 300:
                    return True, response.status_code, round((monotonic() - started) * 1000), "ok"
                last_detail = f"HTTP {response.status_code}"
                if response.status_code < 500:
                    break
            except httpx.HTTPError as exc:
                last_detail = type(exc).__name__
            if attempt == 0:
                await asyncio.sleep(0.25)
        return False, last_status, round((monotonic() - started) * 1000), last_detail or "delivery failed"

    async def send_test(self) -> dict[str, Any]:
        state = await self.store.state()
        saved = state.get("notificationWebhook") or {}
        url = str(saved.get("url") or self.default_url or "")
        if not url:
            raise ValueError("尚未配置出站通知 Webhook URL。")
        payload = format_webhook_payload(
            "webhook_test",
            "PodPond 通知通道连通性测试",
            "这是一条由 PodPond 控制台发出的出站通知测试消息。",
            target="control-plane",
            webhook_url=url,
        )
        ok, status_code, latency_ms, detail = await self._post(url, payload)
        return {"ok": ok, "statusCode": status_code, "latencyMs": latency_ms, "detail": detail}

    async def emit(
        self,
        event: str,
        title: str,
        summary: str,
        *,
        target: str = "",
        thread_id: str = "",
        proposal_id: str = "",
        mode: str = "",
    ) -> None:
        if event not in SUPPORTED_NOTIFY_EVENTS:
            return
        try:
            state = await self.store.state()
            saved = state.get("notificationWebhook") or {}
            url = str(saved.get("url") or self.default_url or "")
            if not url:
                return
            enabled = bool(saved.get("enabled", True)) if saved else True
            events = set(saved.get("events") or SUPPORTED_NOTIFY_EVENTS)
            if not enabled or event not in events:
                return
            payload = format_webhook_payload(
                event, title, summary,
                target=target, thread_id=thread_id, proposal_id=proposal_id, mode=mode,
                webhook_url=url,
            )
            ok, status_code, _, detail = await self._post(url, payload)
            if not ok:
                logger.warning("Notification webhook delivery failed (%s status=%s detail=%s)", event, status_code, detail)
        except Exception as exc:
            logger.warning("Notification webhook dispatch skipped (%s)", type(exc).__name__)

    def notify(
        self,
        event: str,
        title: str,
        summary: str,
        *,
        target: str = "",
        thread_id: str = "",
        proposal_id: str = "",
        mode: str = "",
    ) -> None:
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        task = loop.create_task(self.emit(
            event, title, summary,
            target=target, thread_id=thread_id, proposal_id=proposal_id, mode=mode,
        ))
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    async def close(self) -> None:
        pending = list(self._tasks)
        for task in pending:
            task.cancel()
        if pending:
            await asyncio.gather(*pending, return_exceptions=True)
        self._tasks.clear()
