import asyncio

import fakeredis.aioredis
import fakeredis
import pytest

from app.notifier import RedisNotifier
from app.console import Console
from app.store import Store


@pytest.mark.parametrize("cursor", ["0", "42", "9223372036854775807"])
async def test_publish_wakes_subscriber_with_database_cursor(cursor):
    server = fakeredis.FakeServer()
    publisher = fakeredis.aioredis.FakeRedis(server=server, decode_responses=True)
    subscriber = fakeredis.aioredis.FakeRedis(server=server, decode_responses=True)
    notify = RedisNotifier(publisher, "podpond:test")
    listen = RedisNotifier(subscriber, "podpond:test")
    iterator = listen.subscribe()
    pending = asyncio.create_task(anext(iterator))
    try:
        await asyncio.sleep(0)
        await notify.notify(cursor)
        assert await asyncio.wait_for(pending, timeout=1) is None
    finally:
        pending.cancel()
        await asyncio.gather(pending, return_exceptions=True)
        await iterator.aclose()
        await notify.close()
        await listen.close()


async def test_subscription_ignores_non_cursor_messages():
    server = fakeredis.FakeServer()
    publisher = fakeredis.aioredis.FakeRedis(server=server, decode_responses=True)
    subscriber = fakeredis.aioredis.FakeRedis(server=server, decode_responses=True)
    notify = RedisNotifier(publisher, "podpond:test")
    listen = RedisNotifier(subscriber, "podpond:test")
    iterator = listen.subscribe()
    pending = asyncio.create_task(anext(iterator))
    try:
        await asyncio.sleep(0)
        await publisher.publish("podpond:test", "untrusted")
        await notify.notify("8")
        assert await asyncio.wait_for(pending, timeout=1) is None
    finally:
        pending.cancel()
        await asyncio.gather(pending, return_exceptions=True)
        await iterator.aclose()
        await notify.close()
        await listen.close()


async def test_health_and_close():
    client = fakeredis.aioredis.FakeRedis(decode_responses=True)
    notifier = RedisNotifier(client)

    assert await notifier.ready()
    await notifier.close()
    assert client.connection_pool.connection_kwargs["decode_responses"] is True


async def test_dispatch_queue_consumes_committed_ids_and_preserves_jobs_if_redis_goes_offline(tmp_path):
    redis = fakeredis.FakeServer()
    client = fakeredis.aioredis.FakeRedis(server=redis, decode_responses=True)
    notifier = RedisNotifier(client)
    store = Store(f"sqlite+aiosqlite:///{tmp_path / 'queue.db'}", notifier)
    await store.open()
    try:
        console = Console(store)
        first, second = await console.submit(["First diagnostic", "Second diagnostic"], "operator")
        assert await notifier.next_task() == first
        assert (await console.lease()).thread_id == second
        redis.connected = False
        assert (await console.lease()).thread_id == first
    finally:
        await store.close()
        await notifier.close()


@pytest.mark.parametrize("cursor", ["", "-1", "01x", "０"])
async def test_invalid_cursor_is_not_published(cursor):
    client = fakeredis.aioredis.FakeRedis(decode_responses=True)
    notifier = RedisNotifier(client)

    with pytest.raises(ValueError):
        await notifier.notify(cursor)

    await notifier.close()
