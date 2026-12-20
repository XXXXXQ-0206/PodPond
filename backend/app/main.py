import asyncio
import logging
from collections.abc import Awaitable, Callable, Mapping
from contextlib import AsyncExitStack, asynccontextmanager
from time import monotonic
from uuid import uuid4

import httpx
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, PlainTextResponse

from app.auth import OidcVerifier
from app.actions import ApprovalService
from app.auto_approval import AutoApprovalCoordinator
from app.action_routes import ExecutorPreviewClient, router as actions_router
from app.cluster import create_cluster
from app.config import Settings
from app.console import Console
from app.metrics import ConsoleMetrics
from app.notifications import WebhookNotifier
from app.notifier import RedisNotifier
from app.relay import Relay, router as relay_router
from app.routes import router
from app.store import Store
from app.worker_routes import router as worker_router

logger = logging.getLogger(__name__)
ReadinessCheck = Callable[[], Awaitable[bool]]


def create_app(
    settings: Settings | None = None,
    readiness_checks: Mapping[str, ReadinessCheck] | None = None,
    *,
    cluster_override=None,
    notifier_override=None,
    approvals_override=None,
) -> FastAPI:
    configured_settings = settings or Settings()
    checks = dict(readiness_checks or {})

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        async with AsyncExitStack() as stack:
            upstream_verify = configured_settings.upstream_tls_context()
            if configured_settings.oidc_issuer and configured_settings.oidc_audience:
                client = await stack.enter_async_context(httpx.AsyncClient(timeout=8, trust_env=False, verify=upstream_verify))
                app.state.oidc_verifier = OidcVerifier(configured_settings, client)
            if not configured_settings.database_url:
                yield
                return
            notifier = notifier_override
            if notifier is None and configured_settings.redis_url:
                notifier = RedisNotifier.from_url(configured_settings.redis_url.get_secret_value())
            if notifier is not None:
                stack.push_async_callback(notifier.close)
                checks["redis"] = notifier.ready
            store = Store(configured_settings.database_url.get_secret_value(), notifier)
            stack.push_async_callback(store.close)
            await store.open()
            checks["database"] = store.ready
            policy = configured_settings.active_policy()
            cluster = cluster_override or create_cluster(configured_settings)
            instance = Console(store, cluster, bool(configured_settings.prometheus_url), policy=policy)
            app.state.console = instance
            app.state.relay = (
                Relay(store, require_device=configured_settings.environment == "production")
                if configured_settings.model_relay_token else None
            )
            preview = approvals_override
            if preview is None and configured_settings.executor_preview_url:
                transport = await stack.enter_async_context(httpx.AsyncClient(trust_env=False, verify=upstream_verify))
                preview = ExecutorPreviewClient(configured_settings.executor_preview_url,
                                                configured_settings.executor_shared_token.get_secret_value(),
                                                transport, policy=policy)
            webhook_notifier = WebhookNotifier(
                store,
                default_url=(
                    configured_settings.notify_webhook_url.get_secret_value()
                    if configured_settings.notify_webhook_url else ""
                ),
                verify=upstream_verify,
                allow_loopback=configured_settings.environment != "production",
            )
            stack.push_async_callback(webhook_notifier.close)
            app.state.webhook_notifier = webhook_notifier
            app.state.approvals = (
                ApprovalService(store, preview, preview,
                                preview if hasattr(preview, "preview_remediation") else None,
                                policy=policy, webhook_notifier=webhook_notifier)
                if preview else None
            )
            coordinator = AutoApprovalCoordinator(
                store, app.state.approvals, app.state.relay, webhook_notifier=webhook_notifier,
            )
            app.state.auto_approval = coordinator
            if app.state.approvals is not None:
                app.state.approvals.set_on_proposal_persisted(coordinator.notify_proposal)
            tasks: list[asyncio.Task] = []
            if app.state.approvals is not None:
                tasks.append(asyncio.create_task(coordinator.run_forever()))
            if cluster is not None:
                stack.push_async_callback(cluster.close)
                cluster_healthy = False

                async def cluster_ready() -> bool:
                    return cluster_healthy

                async def refresh() -> None:
                    nonlocal cluster_healthy
                    while True:
                        try:
                            async with asyncio.timeout(20):
                                await instance.refresh_cluster()
                            cluster_healthy = True
                        except Exception as exc:
                            cluster_healthy = False
                            logger.warning("K3s inventory unavailable (%s)", type(exc).__name__)
                        await asyncio.sleep(configured_settings.cluster_poll_seconds)

                async def watchdog() -> None:
                    while True:
                        try:
                            await instance.sweep_watchdog()
                        except Exception as exc:
                            logger.warning("Watchdog scan unavailable (%s)", type(exc).__name__)
                        await asyncio.sleep(15)

                async def worker() -> None:
                    subscription = None
                    if notifier:
                        try:
                            subscription = notifier.subscribe()
                        except Exception as exc:
                            logger.warning("Redis worker subscription init failed (%s)", type(exc).__name__)
                    wake = None
                    worker_id = "Observer-" + uuid4().hex[:8]
                    next_heartbeat = 0.0

                    async def _safe_heartbeat() -> None:
                        nonlocal next_heartbeat
                        if asyncio.get_running_loop().time() < next_heartbeat:
                            return
                        try:
                            await instance.worker_heartbeat(worker_id)
                        except Exception as exc:
                            logger.warning("Read-only worker heartbeat failed (%s)", type(exc).__name__)
                        next_heartbeat = asyncio.get_running_loop().time() + 15

                    async def _safe_close_subscription(sub) -> None:
                        if sub is None:
                            return
                        try:
                            await sub.aclose()
                        except Exception as exc:
                            logger.warning("Redis worker subscription close failed (%s)", type(exc).__name__)

                    try:
                        while True:
                            if subscription and wake is None:
                                wake = asyncio.create_task(anext(subscription))
                                await asyncio.sleep(0)
                            try:
                                if await instance.run_one(worker_id):
                                    continue
                            except Exception as exc:
                                logger.warning("Read-only worker failed (%s)", type(exc).__name__)
                            if wake is None:
                                await _safe_heartbeat()
                                await asyncio.sleep(1)
                                if notifier and subscription is None:
                                    try:
                                        subscription = notifier.subscribe()
                                    except Exception:
                                        subscription = None
                                continue
                            done, _ = await asyncio.wait({wake}, timeout=5)
                            if not done:
                                await _safe_heartbeat()
                            if done:
                                try:
                                    wake.result()
                                except Exception:
                                    logger.warning("Redis worker subscription unavailable")
                                    await _safe_close_subscription(subscription)
                                    subscription = None
                                    await asyncio.sleep(1)
                                    if notifier:
                                        try:
                                            subscription = notifier.subscribe()
                                        except Exception:
                                            subscription = None
                                wake = None
                    finally:
                        if wake:
                            wake.cancel()
                            await asyncio.gather(wake, return_exceptions=True)
                        await _safe_close_subscription(subscription)

                checks["cluster"] = cluster_ready
                tasks.append(asyncio.create_task(refresh()))
                if configured_settings.embedded_watchdog:
                    tasks.append(asyncio.create_task(watchdog()))
                if not configured_settings.worker_token:
                    tasks.extend(asyncio.create_task(worker()) for _ in range(configured_settings.worker_concurrency))
            try:
                yield
            finally:
                for task in tasks:
                    task.cancel()
                await asyncio.gather(*tasks, return_exceptions=True)
                app.state.console = None
                app.state.relay = None
                app.state.approvals = None
                app.state.auto_approval = None
                app.state.webhook_notifier = None

    app = FastAPI(title=configured_settings.service_name, lifespan=lifespan)
    app.state.settings = configured_settings
    app.state.readiness_checks = checks
    app.state.console = None
    app.state.relay = None
    app.state.approvals = None
    app.state.auto_approval = None
    app.state.webhook_notifier = None
    app.state.oidc_verifier = None
    app.state.metrics = ConsoleMetrics()
    app.include_router(router, prefix=configured_settings.api_prefix)
    app.include_router(relay_router, prefix=configured_settings.api_prefix)
    app.include_router(worker_router, prefix=configured_settings.api_prefix)
    app.include_router(actions_router, prefix=configured_settings.api_prefix)

    @app.middleware("http")
    async def record_metrics(request: Request, call_next):
        started = monotonic()
        status_code = 500
        try:
            response = await call_next(request)
            status_code = response.status_code
            return response
        finally:
            path = request.url.path
            if path not in {"/health/live", "/health/ready", "/metrics"}:
                route = request.scope.get("route")
                template = getattr(route, "path", None) or "__unmatched__"
                app.state.metrics.record_http(request.method, template, status_code, monotonic() - started)

    @app.get("/metrics", include_in_schema=False)
    async def prometheus_metrics(request: Request) -> PlainTextResponse:
        active_threads = queued_jobs = pending_approvals = 0
        if instance := request.app.state.console:
            state = await instance.store.state()
            threads = state.get("snapshot", {}).get("threads", [])
            active_threads = sum(1 for row in threads if row.get("status") != "resolved")
            pending_approvals = sum(1 for row in threads if row.get("pendingApproval"))
            queued_jobs = sum(1 for job in state.get("jobs", {}).values() if job.get("expires", 0) <= 0)
        body = request.app.state.metrics.render(
            active_threads=active_threads, queued_jobs=queued_jobs, pending_approvals=pending_approvals,
        )
        return PlainTextResponse(body, media_type="text/plain; version=0.0.4; charset=utf-8")

    @app.get("/health/live")
    async def live() -> dict[str, str]:
        return {"status": "ok"}

    @app.get("/health/ready")
    async def ready(request: Request) -> JSONResponse:
        configured = request.app.state.readiness_checks
        if not configured:
            return JSONResponse(
                status_code=503,
                content={
                    "status": "not_ready",
                    "checks": {"dependencies": "not_configured"},
                },
            )

        async def check_dependency(name: str, check: ReadinessCheck) -> tuple[str, str]:
            try:
                async with asyncio.timeout(1):
                    return name, "ok" if await check() else "failed"
            except Exception as exc:
                logger.warning("Readiness check failed for %s (%s)", name, type(exc).__name__)
                return name, "failed"

        results = dict(await asyncio.gather(*(check_dependency(name, check) for name, check in configured.items())))
        ready = all(result == "ok" for name, result in results.items() if name != "redis")
        status = "ok" if results.get("redis") != "failed" else "degraded"
        return JSONResponse(
            status_code=200 if ready else 503,
            content={
                "status": status if ready else "not_ready",
                "checks": results,
            },
        )

    return app


app = create_app()
