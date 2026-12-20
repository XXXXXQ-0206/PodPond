import asyncio
import gc
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from copy import deepcopy
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import (
    BigInteger,
    Column,
    DateTime,
    Float,
    Index,
    Integer,
    JSON,
    MetaData,
    String,
    Table,
    bindparam,
    delete,
    insert,
    select,
    text,
    update,
)
from sqlalchemy.dialects.postgresql import JSONB, insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncConnection, create_async_engine

from app.notifier import EventNotifier

metadata = MetaData()
document = JSON().with_variant(JSONB(), "postgresql")
projection = Table(
    "console_projection", metadata,
    Column("id", Integer, primary_key=True),
    Column("state", document, nullable=False),
)
journal = Table(
    "console_event", metadata,
    Column("sequence", BigInteger, primary_key=True, autoincrement=False),
    Column("thread_id", String(64)),
    Column("envelope", document, nullable=False),
)
Index("ix_console_event_thread_sequence", journal.c.thread_id, journal.c.sequence)
spills = Table(
    "console_spill", metadata,
    Column("ref_id", String(64), primary_key=True),
    Column("content", document, nullable=False),
    Column("created_at", DateTime(timezone=True), nullable=True, server_default=text("CURRENT_TIMESTAMP")),
)
Index("ix_console_spill_created_at", spills.c.created_at)

relay_store = Table(
    "console_relay_state", metadata,
    Column("id", Integer, primary_key=True),
    Column("state", document, nullable=False),
)
worker_heartbeats = Table(
    "console_worker_heartbeat", metadata,
    Column("worker_id", String(128), primary_key=True),
    Column("heartbeat_epoch", Float, nullable=False),
    Column("status", String(32), nullable=False),
    Column("row", document, nullable=False),
)
Index("ix_console_worker_heartbeat_epoch", worker_heartbeats.c.heartbeat_epoch)

RELAY_KEYS = (
    "relay_presence",
    "relay_scope_presence",
    "relay_connections",
    "relay_jobs",
    "relay_sessions",
    "relay_devices",
)


def empty_relay_state() -> dict[str, Any]:
    return {key: {} for key in RELAY_KEYS}


def timestamp() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds")


def default_authorization_policy() -> dict[str, Any]:
    return {"mode": "manual", "timeoutSeconds": 60}


def empty_snapshot() -> dict[str, Any]:
    return {
        "cursor": "0", "routerTimeline": [], "threads": [], "pods": [],
        "events": [], "auditLogs": [], "watchdogLogs": [], "suppressedAlerts": [],
        "rawAlertCount": 0, "suppressedCount": 0,
        "authorizationPolicy": default_authorization_policy(),
    }


def prune_archived_threads(snapshot: dict[str, Any], *, max_resolved: int = 200) -> None:
    """Keep active/pending threads and the most recent resolved threads bounded."""
    threads = snapshot.get("threads", [])
    if len(threads) <= max_resolved:
        return
    retained_ids: set[str] = set()
    for thread in threads:
        if thread.get("status") != "resolved" or thread.get("pendingApproval"):
            retained_ids.add(thread["id"])
            if parent := thread.get("parentThreadId"):
                retained_ids.add(parent)
            if turn := thread.get("routerTurnThreadId"):
                retained_ids.add(turn)
    kept: list[dict[str, Any]] = []
    resolved_count = 0
    for thread in threads:
        tid = thread["id"]
        if tid in retained_ids or thread.get("status") != "resolved":
            kept.append(thread)
        elif resolved_count < max_resolved:
            kept.append(thread)
            resolved_count += 1
    snapshot["threads"] = kept


@dataclass
class RelayChange:
    state: dict[str, Any]
    dirty: bool = False

    def touch(self) -> None:
        self.dirty = True


@dataclass
class Change:
    state: dict[str, Any]
    connection: AsyncConnection
    events: list[dict] = field(default_factory=list)
    dirty: bool = False

    def touch(self) -> None:
        """Persist projection-only changes that do not belong in the user event stream."""
        self.dirty = True

    @property
    def snapshot(self) -> dict:
        return self.state["snapshot"]

    def emit(self, kind: str, payload: dict | list, thread_id: str | None = None) -> None:
        sequence = int(self.snapshot["cursor"]) + 1
        self.snapshot["cursor"] = str(sequence)
        self.events.append({
            "sequence": sequence, "thread_id": thread_id,
            "envelope": {"id": str(sequence), "timestamp": timestamp(), "type": kind, "payload": payload},
        })

    async def save_spill(self, spill: dict) -> None:
        existing = await self.connection.execute(select(spills.c.ref_id).where(spills.c.ref_id == spill["refId"]))
        if existing.first() is not None:
            return
        await self.connection.execute(insert(spills).values(
            ref_id=spill["refId"], content=spill, created_at=datetime.now(UTC),
        ))


class Store:
    def __init__(self, url: str, notifier: EventNotifier | None = None):
        self.engine = create_async_engine(url, pool_pre_ping=True, hide_parameters=True)
        self.notifier = notifier

    async def open(self) -> None:
        async with self.engine.begin() as connection:
            if connection.dialect.name == "postgresql":
                await connection.execute(text("SELECT pg_advisory_xact_lock(321802419)"))
            await connection.run_sync(metadata.create_all)
            await connection.execute(text(
                "INSERT INTO console_projection (id, state) "
                "VALUES (1, :state) ON CONFLICT (id) DO NOTHING"
            ).bindparams(bindparam("state", type_=document)), {
                "state": {"snapshot": empty_snapshot(), "jobs": {}, "alerts": {}},
            })
            await connection.execute(text(
                "INSERT INTO console_relay_state (id, state) "
                "VALUES (1, :state) ON CONFLICT (id) DO NOTHING"
            ).bindparams(bindparam("state", type_=document)), {
                "state": empty_relay_state(),
            })

            # One-time migration if an existing projection row still holds relay_* or workers.
            proj_state = (await connection.execute(
                select(projection.c.state).where(projection.c.id == 1)
            )).scalar_one()
            migrated_relay = False
            relay_doc = dict((await connection.execute(
                select(relay_store.c.state).where(relay_store.c.id == 1)
            )).scalar_one())
            for key in RELAY_KEYS:
                if key in proj_state and proj_state[key]:
                    if not relay_doc.get(key):
                        relay_doc[key] = proj_state[key]
                        migrated_relay = True
            if migrated_relay:
                await connection.execute(
                    update(relay_store).where(relay_store.c.id == 1).values(state=relay_doc)
                )

            if isinstance(proj_state.get("workers"), dict) and proj_state["workers"]:
                existing_workers = set((await connection.scalars(select(worker_heartbeats.c.worker_id))).all())
                for wid, wdata in proj_state["workers"].items():
                    if wid not in existing_workers and isinstance(wdata, dict):
                        await connection.execute(insert(worker_heartbeats).values(
                            worker_id=wid,
                            heartbeat_epoch=float(wdata.get("heartbeat_epoch", 0)),
                            status=str(wdata.get("status", "IDLE")),
                            row=wdata,
                        ))

            cleaned_proj = {
                k: v for k, v in proj_state.items() if k not in RELAY_KEYS and k != "workers"
            }
            snapshot_dirty = False
            if isinstance(cleaned_proj.get("snapshot"), dict) and "authorizationPolicy" not in cleaned_proj["snapshot"]:
                cleaned_proj["snapshot"] = {
                    **cleaned_proj["snapshot"],
                    "authorizationPolicy": default_authorization_policy(),
                }
                snapshot_dirty = True
            if len(cleaned_proj) != len(proj_state) or snapshot_dirty:
                await connection.execute(
                    update(projection).where(projection.c.id == 1).values(state=cleaned_proj)
                )

    async def close(self) -> None:
        await self.engine.dispose()
        if self.engine.dialect.name == "sqlite":
            # Flush pending aiosqlite GC termination tasks before BlockingPortal cancels loop tasks.
            gc.collect()
            await asyncio.sleep(0.05)

    async def ready(self) -> bool:
        async with self.engine.connect() as connection:
            return await connection.scalar(select(projection.c.id).where(projection.c.id == 1)) == 1

    async def notifications_ready(self) -> bool:
        return await self.notifier.ready() if self.notifier else False

    async def next_diagnostic(self) -> str | None:
        if self.notifier is not None:
            try:
                return await self.notifier.next_task()
            except Exception:
                # Claiming from the durable projection remains available during a Redis outage.
                pass
        return None

    async def prune_spills(self, *, before: datetime, batch_size: int = 1000) -> int:
        if not 1 <= batch_size <= 10_000:
            raise ValueError("Spill cleanup batch size must be between 1 and 10000")
        async with self.engine.begin() as connection:
            query = select(spills.c.ref_id).where(spills.c.created_at < before).order_by(
                spills.c.created_at, spills.c.ref_id,
            ).limit(batch_size)
            if connection.dialect.name == "postgresql":
                query = query.with_for_update(skip_locked=True)
            expired = list((await connection.scalars(query)).all())
            if not expired:
                return 0
            result = await connection.execute(delete(spills).where(spills.c.ref_id.in_(expired)))
            return result.rowcount

    @asynccontextmanager
    async def relay_change(self) -> AsyncIterator[RelayChange]:
        async with self.engine.begin() as connection:
            if connection.dialect.name == "sqlite":
                await connection.execute(update(relay_store).where(relay_store.c.id == 1).values(id=1))
            raw = (await connection.execute(
                select(relay_store.c.state).where(relay_store.c.id == 1).with_for_update()
            )).scalar_one()
            state = {**empty_relay_state(), **(raw or {})}
            before = deepcopy(state)
            change = RelayChange(state)
            yield change
            if change.dirty or change.state != before:
                await connection.execute(
                    update(relay_store).where(relay_store.c.id == 1).values(state=change.state)
                )

    async def relay_state(self) -> dict[str, Any]:
        async with self.engine.connect() as connection:
            raw = (await connection.execute(
                select(relay_store.c.state).where(relay_store.c.id == 1)
            )).scalar_one()
            return {**empty_relay_state(), **(raw or {})}

    @staticmethod
    def _dialect_insert(dialect_name: str):
        return pg_insert(worker_heartbeats) if dialect_name == "postgresql" else sqlite_insert(worker_heartbeats)

    async def upsert_worker_heartbeat(
        self, worker_id: str, heartbeat_epoch: float, status: str, row: dict[str, Any],
        *, only_if_not_running: bool = False, stale_after: float = 45.0,
    ) -> tuple[dict[str, Any] | None, bool]:
        payload = {"heartbeat_epoch": heartbeat_epoch, **row}
        async with self.engine.begin() as connection:
            existing_pair = (await connection.execute(
                select(
                    worker_heartbeats.c.row,
                    worker_heartbeats.c.status,
                    worker_heartbeats.c.heartbeat_epoch,
                ).where(worker_heartbeats.c.worker_id == worker_id).with_for_update()
            )).first()
            if existing_pair is None:
                stmt = self._dialect_insert(connection.dialect.name).values(
                    worker_id=worker_id, heartbeat_epoch=heartbeat_epoch, status=status, row=payload,
                ).on_conflict_do_nothing(index_elements=[worker_heartbeats.c.worker_id])
                result = await connection.execute(stmt)
                if result.rowcount:
                    return None, True
                existing_pair = (await connection.execute(
                    select(
                        worker_heartbeats.c.row,
                        worker_heartbeats.c.status,
                        worker_heartbeats.c.heartbeat_epoch,
                    ).where(worker_heartbeats.c.worker_id == worker_id).with_for_update()
                )).first()
                if existing_pair is None:
                    return None, False
            existing_row, existing_status, existing_epoch = existing_pair
            if (
                only_if_not_running
                and existing_status == "RUNNING"
                and (heartbeat_epoch - float(existing_epoch or 0.0)) <= stale_after
            ):
                return dict(existing_row), False
            await connection.execute(
                update(worker_heartbeats).where(worker_heartbeats.c.worker_id == worker_id)
                .values(heartbeat_epoch=heartbeat_epoch, status=status, row=payload)
            )
            return dict(existing_row), True

    async def list_workers(self) -> dict[str, dict[str, Any]]:
        async with self.engine.connect() as connection:
            rows = (await connection.execute(
                select(worker_heartbeats.c.worker_id, worker_heartbeats.c.row)
            )).all()
            return {wid: dict(data) for wid, data in rows}

    async def delete_workers(self, worker_ids: list[str]) -> None:
        if not worker_ids:
            return
        async with self.engine.begin() as connection:
            await connection.execute(
                delete(worker_heartbeats).where(worker_heartbeats.c.worker_id.in_(worker_ids))
            )

    @asynccontextmanager
    async def change(self) -> AsyncIterator[Change]:
        committed_cursor = None
        queued = ()
        async with self.engine.begin() as connection:
            # SQLite acquires its write lock before reading. PostgreSQL locks this row.
            if connection.dialect.name == "sqlite":
                await connection.execute(update(projection).where(projection.c.id == 1).values(id=1))
            raw_proj = (await connection.execute(
                select(projection.c.state).where(projection.c.id == 1).with_for_update()
            )).scalar_one()
            raw_relay = (await connection.execute(
                select(relay_store.c.state).where(relay_store.c.id == 1).with_for_update()
            )).scalar_one()
            worker_rows = {
                wid: dict(data)
                for wid, data in (await connection.execute(
                    select(worker_heartbeats.c.worker_id, worker_heartbeats.c.row)
                    .order_by(worker_heartbeats.c.worker_id)
                    .with_for_update()
                )).all()
            }

            relay_merged = {**empty_relay_state(), **(raw_relay or {})}
            relay_before = deepcopy(relay_merged)
            workers_before = deepcopy(worker_rows)

            state = dict(raw_proj)
            if isinstance(state.get("snapshot"), dict) and "authorizationPolicy" not in state["snapshot"]:
                state["snapshot"]["authorizationPolicy"] = default_authorization_policy()
            for key in RELAY_KEYS:
                if key not in state or state[key] != relay_merged[key]:
                    state[key] = deepcopy(relay_merged[key])
            state["workers"] = deepcopy(worker_rows)

            change = Change(state, connection)
            yield change

            relay_after = {key: state.get(key, {}) for key in RELAY_KEYS}
            if relay_after != relay_before:
                await connection.execute(
                    update(relay_store).where(relay_store.c.id == 1).values(state=relay_after)
                )

            workers_after = state.get("workers", {})
            if workers_after != workers_before:
                removed = [wid for wid in workers_before if wid not in workers_after]
                if removed:
                    await connection.execute(
                        delete(worker_heartbeats).where(worker_heartbeats.c.worker_id.in_(removed))
                    )
                for wid, wdata in workers_after.items():
                    if wid not in workers_before:
                        stmt = self._dialect_insert(connection.dialect.name).values(
                            worker_id=wid,
                            heartbeat_epoch=float(wdata.get("heartbeat_epoch", 0)),
                            status=str(wdata.get("status", "IDLE")),
                            row=wdata,
                        ).on_conflict_do_update(
                            index_elements=[worker_heartbeats.c.worker_id],
                            set_={
                                "heartbeat_epoch": float(wdata.get("heartbeat_epoch", 0)),
                                "status": str(wdata.get("status", "IDLE")),
                                "row": wdata,
                            },
                        )
                        await connection.execute(stmt)
                    elif workers_before[wid] != wdata:
                        await connection.execute(
                            update(worker_heartbeats).where(worker_heartbeats.c.worker_id == wid).values(
                                heartbeat_epoch=float(wdata.get("heartbeat_epoch", 0)),
                                status=str(wdata.get("status", "IDLE")),
                                row=wdata,
                            )
                        )

            # Strip hot relay/worker keys from console_projection row so it stays lean.
            cleaned_proj = {k: v for k, v in state.items() if k not in RELAY_KEYS and k != "workers"}
            if change.events or change.dirty:
                prune_archived_threads(cleaned_proj["snapshot"])
                await connection.execute(
                    update(projection).where(projection.c.id == 1).values(state=cleaned_proj)
                )
            if change.events:
                await connection.execute(insert(journal), change.events)
                committed_cursor = str(change.events[-1]["sequence"])
                queued = tuple(dict.fromkeys(
                    event["thread_id"] for event in change.events
                    if event["envelope"]["type"] == "thread.updated"
                    and event["envelope"]["payload"].get("status") == "queued"
                ))
        # PostgreSQL is authoritative. A Redis outage only delays wakeups.
        if committed_cursor and self.notifier:
            try:
                await self.notifier.notify(committed_cursor, queued)
            except Exception:
                import logging

                logging.getLogger(__name__).warning("Redis event notification unavailable")

    async def snapshot(self) -> dict:
        return (await self.state())["snapshot"]

    async def state(self) -> dict:
        async with self.engine.connect() as connection:
            proj = dict((await connection.execute(
                select(projection.c.state).where(projection.c.id == 1)
            )).scalar_one())
            relay = (await connection.execute(
                select(relay_store.c.state).where(relay_store.c.id == 1)
            )).scalar_one()
            worker_rows = {
                wid: dict(data)
                for wid, data in (await connection.execute(
                    select(worker_heartbeats.c.worker_id, worker_heartbeats.c.row)
                    .order_by(worker_heartbeats.c.worker_id)
                    .with_for_update()
                )).all()
            }
        merged = {**proj, **empty_relay_state(), **(relay or {})}
        if isinstance(merged.get("snapshot"), dict) and "authorizationPolicy" not in merged["snapshot"]:
            merged["snapshot"] = {
                **merged["snapshot"],
                "authorizationPolicy": default_authorization_policy(),
            }
        merged["workers"] = worker_rows
        return merged

    async def events_after(self, cursor: int, thread_id: str | None = None) -> list[dict]:
        query = select(journal.c.envelope).where(journal.c.sequence > cursor)
        if thread_id:
            query = query.where(journal.c.thread_id == thread_id)
        async with self.engine.connect() as connection:
            result = await connection.scalars(query.order_by(journal.c.sequence).limit(128))
            return list(result)

    async def router_history(self, thread_ids: list[str], cursor: int) -> list[dict]:
        query = select(journal.c.sequence, journal.c.envelope["payload"]).where(
            journal.c.sequence <= cursor, journal.c.envelope["type"].as_string() == "router.item",
        )
        rows = []
        async with self.engine.connect() as connection:
            # Batch the IDs so a large incident tree stays under database bind limits.
            for start in range(0, len(thread_ids), 200):
                chunk = thread_ids[start:start + 200]
                rows.extend(await connection.execute(query.where(journal.c.thread_id.in_(chunk))))
        return [row[1] for row in sorted(rows, key=lambda row: row[0])]

    async def spill(self, ref_id: str) -> dict | None:
        async with self.engine.connect() as connection:
            return await connection.scalar(select(spills.c.content).where(spills.c.ref_id == ref_id))
