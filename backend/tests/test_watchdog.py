import asyncio

import httpx

from app.console import Console
from app.store import Store
from app.watchdog import create_watchdog_app


async def test_watchdog_reclaims_a_crashed_worker_while_new_claims_are_paused(tmp_path, monkeypatch):
    store = Store(f"sqlite+aiosqlite:///{tmp_path / 'state.db'}")
    await store.open()
    try:
        now = [1000.0]
        monkeypatch.setattr("app.console.time", lambda: now[0])
        router = Console(store)
        (thread_id,) = await router.submit(["observe order-api"], "operator")
        previous = await router.lease("Worker-previous", external=True)
        now[0] += 121

        watchdog = create_watchdog_app(store)
        async with watchdog.router.lifespan_context(watchdog), httpx.AsyncClient(
            transport=httpx.ASGITransport(app=watchdog), base_url="http://localhost",
        ) as client:
            async with asyncio.timeout(2):
                while (await client.get("/health/ready")).status_code != 200:
                    await asyncio.sleep(0.01)
        state = await store.state()
        assert state["jobs"][thread_id]["generation"] is None
        thread, = state["snapshot"]["threads"]
        assert thread["status"] == "queued"
        row, = state["snapshot"]["watchdogLogs"]
        assert (row["status"], row["heartbeat"]) == ("STALE", "121s")
        assert not await router.renew_lease(previous, external=True)
        assert not await router.retry(previous, "late failure")
        current = await router.lease("Worker-replacement", external=True)
        assert current.thread_id == thread_id and current.generation != previous.generation
    finally:
        await store.close()


async def test_watchdog_fences_repeatedly_expired_work_even_without_a_separate_sweep(tmp_path, monkeypatch):
    store = Store(f"sqlite+aiosqlite:///{tmp_path / 'state.db'}")
    await store.open()
    try:
        now = [1234.0]
        monkeypatch.setattr("app.console.time", lambda: now[0])
        monkeypatch.setattr("app.console.MAX_OBSERVATION_ATTEMPTS", 2)
        router = Console(store)
        await router.submit(["observe order-api"], "operator")
        old = await router.lease("Worker-first", external=True)
        now[0] += 120
        latest = await router.lease("Worker-second", external=True)
        assert latest.generation != old.generation
        now[0] += 120
        assert await router.lease("Worker-third", external=True) is None
        state = await store.state()
        assert state["jobs"] == {}
        assert "诊断已熔断" in state["snapshot"]["threads"][0]["postMortem"]
        assert state["snapshot"]["watchdogLogs"][0]["status"] == "CIRCUIT_BROKEN"
    finally:
        await store.close()


async def test_watchdog_marks_long_stale_worker_offline_and_deduplicates_idle_heartbeats(tmp_path, monkeypatch):
    store = Store(f"sqlite+aiosqlite:///{tmp_path / 'offline.db'}")
    await store.open()
    try:
        now = [2000.0]
        monkeypatch.setattr("app.console.time", lambda: now[0])
        router = Console(store)
        await router.worker_heartbeat("Worker-idle")
        before_cursor = int((await store.snapshot())["cursor"])
        now[0] += 5
        await router.worker_heartbeat("Worker-idle")
        assert int((await store.snapshot())["cursor"]) == before_cursor

        now[0] += 950
        await router.sweep_watchdog(stale_after=45, offline_after=900)
        state = await store.state()
        row = next(item for item in state["snapshot"]["watchdogLogs"] if item["worker"] == "Worker-idle")
        assert row["status"] == "OFFLINE"
    finally:
        await store.close()
