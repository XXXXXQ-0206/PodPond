from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select

from app.store import Store, spills
from app.watchdog import create_watchdog_app


def spill(ref: str) -> dict:
    return {"refId": ref, "namespace": "demo-app", "podName": "order-api-0", "lines": [],
            "totalLines": 0, "compressedTokens": 0, "compressionRatio": "100%"}


async def test_prune_spills_is_bounded_and_orders_oldest_first(tmp_path):
    store = Store(f"sqlite+aiosqlite:///{tmp_path / 'retention.db'}")
    await store.open()
    old = datetime.now(UTC) - timedelta(days=45)
    fresh = datetime.now(UTC) - timedelta(days=1)
    try:
        async with store.engine.begin() as connection:
            await connection.execute(spills.insert(), [
                {"ref_id": "spill-old-1", "content": spill("spill-old-1"), "created_at": old},
                {"ref_id": "spill-old-2", "content": spill("spill-old-2"), "created_at": old + timedelta(seconds=1)},
                {"ref_id": "spill-new", "content": spill("spill-new"), "created_at": fresh},
            ])

        assert await store.prune_spills(before=datetime.now(UTC) - timedelta(days=30), batch_size=1) == 1
        async with store.engine.connect() as connection:
            remaining = set((await connection.scalars(select(spills.c.ref_id))).all())
        assert remaining == {"spill-old-2", "spill-new"}
        assert await store.prune_spills(before=datetime.now(UTC) - timedelta(days=30), batch_size=8) == 1
        assert await store.prune_spills(before=datetime.now(UTC) - timedelta(days=30)) == 0
        with pytest.raises(ValueError, match="batch size"):
            await store.prune_spills(before=datetime.now(UTC), batch_size=10_001)
    finally:
        await store.close()


async def test_standalone_watchdog_runs_spill_retention_on_start(tmp_path, monkeypatch):
    import asyncio

    store = Store(f"sqlite+aiosqlite:///{tmp_path / 'watchdog-retention.db'}")
    await store.open()
    try:
        async with store.change() as change:
            await change.save_spill(spill("expired-spill"))
        async with store.change() as change:
            await change.save_spill(spill("active-spill"))
        expired_at = datetime.now(UTC) - timedelta(days=45)
        async with store.engine.begin() as connection:
            await connection.execute(spills.update().where(spills.c.ref_id == "expired-spill")
                                     .values(created_at=expired_at))

        monkeypatch.setenv("PODPOND_SPILL_RETENTION_DAYS", "30")
        watchdog = create_watchdog_app(store)
        async with watchdog.router.lifespan_context(watchdog):
            async with asyncio.timeout(2):
                while await store.spill("expired-spill") is not None:
                    await asyncio.sleep(0.01)
            assert await store.spill("active-spill") is not None
    finally:
        await store.close()


def test_invalid_retention_configuration_is_rejected(monkeypatch):
    import asyncio
    import pytest

    monkeypatch.setenv("PODPOND_SPILL_RETENTION_DAYS", "0")
    watchdog = create_watchdog_app(object())

    async def check():
        async with watchdog.router.lifespan_context(watchdog):
            raise AssertionError("invalid retention must fail before serving")

    with pytest.raises(RuntimeError, match="retention"):
        asyncio.run(check())
