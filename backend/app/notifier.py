import asyncio
import re
from collections.abc import AsyncIterator
from typing import Protocol, runtime_checkable

from redis.asyncio import Redis


@runtime_checkable
class EventNotifier(Protocol):
    async def notify(self, cursor: str, queued: tuple[str, ...] = ()) -> None: ...

    async def next_task(self) -> str | None: ...

    async def subscribe(self) -> AsyncIterator[None]: ...

    async def ready(self) -> bool: ...

    async def close(self) -> None: ...


class RedisNotifier:
    def __init__(self, client: Redis, channel: str = "podpond:events") -> None:
        self._client = client
        self._channel = channel
        self._queue = channel + ":diagnostics"

    @classmethod
    def from_url(cls, url: str) -> "RedisNotifier":
        client = Redis.from_url(
            url,
            decode_responses=True,
            socket_connect_timeout=2,
            socket_timeout=None,
            health_check_interval=30,
        )
        return cls(client)

    async def notify(self, cursor: str, queued: tuple[str, ...] = ()) -> None:
        if not cursor.isascii() or not cursor.isdecimal():
            raise ValueError("The event cursor must be a decimal sequence")
        async with asyncio.timeout(2):
            async with self._client.pipeline() as pipeline:
                if queued:
                    pipeline.rpush(self._queue, *queued)
                    pipeline.ltrim(self._queue, -4096, -1)
                    pipeline.expire(self._queue, 86400)
                pipeline.publish(self._channel, cursor)
                await pipeline.execute()

    async def next_task(self) -> str | None:
        async with asyncio.timeout(0.5):
            ident = await self._client.lpop(self._queue)
        return ident if isinstance(ident, str) and re.fullmatch(r"T-[a-f0-9]{32}", ident) else None

    async def subscribe(self) -> AsyncIterator[None]:
        pubsub = self._client.pubsub(ignore_subscribe_messages=True)
        try:
            await pubsub.subscribe(self._channel)
            async for message in pubsub.listen():
                payload = message.get("data")
                if isinstance(payload, str) and payload.isascii() and payload.isdecimal():
                    yield None
        finally:
            await pubsub.aclose()

    async def ready(self) -> bool:
        async with asyncio.timeout(2):
            return bool(await self._client.ping())

    async def close(self) -> None:
        await self._client.aclose()
