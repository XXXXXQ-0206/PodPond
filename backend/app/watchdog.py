"""Standalone watchdog for Worker heartbeats and diagnostic leases."""

import asyncio
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
import logging
import os

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from app.console import Console
from app.notifier import RedisNotifier
from app.store import Store

logger = logging.getLogger(__name__)
SWEEP_INTERVAL = 10
SPILL_CLEANUP_INTERVAL = 3600
SPILL_CLEANUP_BATCH = 10_000


def create_watchdog_app(store: Store | None = None) -> FastAPI:
    @asynccontextmanager
    async def lifespan(app: FastAPI):
        notifier = None
        database = store
        if database is None:
            url = os.environ.get("PODPOND_DATABASE_URL", "")
            if not url.startswith("postgresql+asyncpg://"):
                raise RuntimeError("The Watchdog requires a PostgreSQL URL")
            redis_url = os.environ.get("PODPOND_REDIS_URL")
            notifier = RedisNotifier.from_url(redis_url) if redis_url else None
            database = Store(url, notifier)
        retention_days = int(os.environ.get("PODPOND_SPILL_RETENTION_DAYS", "30"))
        if not 1 <= retention_days <= 3650:
            raise RuntimeError("The Watchdog spill retention must be between 1 and 3650 days")
        cleanup_batch = int(os.environ.get("PODPOND_SPILL_CLEANUP_BATCH", str(SPILL_CLEANUP_BATCH)))
        if not 1 <= cleanup_batch <= SPILL_CLEANUP_BATCH:
            raise RuntimeError("The Watchdog spill cleanup batch exceeds the supported bound")
        console = Console(database)
        app.state.last_sweep = None
        app.state.last_spill_cleanup = None

        async def run() -> None:
            while True:
                loop = asyncio.get_running_loop()
                try:
                    async with asyncio.timeout(8):
                        await console.sweep_watchdog()
                    app.state.last_sweep = loop.time()
                except Exception as exc:
                    logger.warning("Watchdog sweep unavailable (%s)", type(exc).__name__)
                if (app.state.last_spill_cleanup is None
                        or loop.time() - app.state.last_spill_cleanup >= SPILL_CLEANUP_INTERVAL):
                    try:
                        async with asyncio.timeout(8):
                            cutoff = datetime.now(UTC) - timedelta(days=retention_days)
                            removed = await database.prune_spills(before=cutoff, batch_size=cleanup_batch)
                        app.state.last_spill_cleanup = loop.time()
                        if removed:
                            logger.info("Watchdog removed %d expired spill records", removed)
                    except Exception as exc:
                        logger.warning("Watchdog spill cleanup unavailable (%s)", type(exc).__name__)
                await asyncio.sleep(SWEEP_INTERVAL)

        worker = asyncio.create_task(run())
        try:
            yield
        finally:
            worker.cancel()
            await asyncio.gather(worker, return_exceptions=True)
            if store is None:
                await database.close()
            if notifier is not None:
                await notifier.close()

    app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)

    @app.get("/health/live")
    async def live() -> dict:
        return {"status": "ok"}

    @app.get("/health/ready")
    async def ready(request: Request) -> JSONResponse:
        last = request.app.state.last_sweep
        recent = last is not None and asyncio.get_running_loop().time() - last <= 3 * SWEEP_INTERVAL
        return JSONResponse({"status": "ok" if recent else "unavailable"}, status_code=200 if recent else 503)

    return app


app = create_watchdog_app()
