import asyncio

import httpx
from fastapi import FastAPI

from app.config import Settings
from app.main import create_app


async def healthy() -> bool:
    return True


async def unhealthy() -> bool:
    return False


async def get(app: FastAPI, path: str) -> httpx.Response:
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        return await client.get(path)


async def test_liveness_does_not_require_external_services() -> None:
    response = await get(create_app(), "/health/live")

    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


async def test_readiness_is_not_ready_without_dependency_checks() -> None:
    response = await get(create_app(), "/health/ready")

    assert response.status_code == 503
    assert response.json() == {
        "status": "not_ready",
        "checks": {"dependencies": "not_configured"},
    }


async def test_readiness_reports_failed_dependency_without_leaking_details() -> None:
    response = await get(
        create_app(readiness_checks={"database": unhealthy}),
        "/health/ready",
    )

    assert response.status_code == 503
    assert response.json() == {
        "status": "not_ready",
        "checks": {"database": "failed"},
    }


async def test_readiness_succeeds_when_configured_dependencies_are_healthy() -> None:
    response = await get(
        create_app(readiness_checks={"database": healthy}),
        "/health/ready",
    )

    assert response.status_code == 200
    assert response.json() == {
        "status": "ok",
        "checks": {"database": "ok"},
    }


async def test_redis_timeout_keeps_api_ready_for_postgres_fallback(tmp_path) -> None:
    class UnresponsiveRedis:
        async def ready(self):
            await asyncio.Event().wait()

        async def close(self):
            pass

    app = create_app(
        Settings(database_url=f"sqlite+aiosqlite:///{(tmp_path / 'health.db').as_posix()}"),
        notifier_override=UnresponsiveRedis(),
    )
    async with app.router.lifespan_context(app), asyncio.timeout(2):
        response = await get(app, "/health/ready")

    assert response.status_code == 200
    assert response.json() == {
        "status": "degraded",
        "checks": {"database": "ok", "redis": "failed"},
    }
