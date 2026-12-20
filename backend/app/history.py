from collections import defaultdict

from app.console import NAMESPACE
from app.store import Store


def _reconcile_approval(item: dict, proposals: dict[str, dict]) -> dict:
    if item.get("kind") != "approval":
        return item
    proposal = proposals.get(item["proposal"]["id"])
    if not proposal or proposal["threadId"] != item["threadId"]:
        return item
    status = proposal["status"]
    if status == "pending":
        return item
    if status in {"approved", "completed"}:
        return {**item, "status": "approved", "instruction": None}
    if proposal.get("decision") == "rejected":
        return {**item, "status": "rejected", "instruction": proposal.get("instruction")}
    if detail := proposal.get("executionDetail"):
        return {**item, "status": "rejected", "instruction": "变更未完成：" + detail[:160]}
    if status == "expired":
        return {**item, "status": "rejected", "instruction": "提案已过期，请重新生成。"}
    return item


async def read_session_history(store: Store, thread_id: str, *, namespace: str | None = None) -> dict | None:
    state = await store.state()
    snapshot = state["snapshot"]
    target_ns = namespace or NAMESPACE
    threads = [thread for thread in snapshot["threads"] if thread["namespace"] == target_ns]
    thread = next((candidate for candidate in threads if candidate["id"] == thread_id), None)
    if thread is None:
        return None

    children = defaultdict(list)
    for candidate in reversed(threads):
        if parent_id := candidate.get("parentThreadId"):
            children[parent_id].append(candidate)
    related = []
    selected_ids = {thread_id}
    parents = [thread_id]
    for parent_id in parents:
        for child in children[parent_id]:
            if child["id"] in selected_ids:
                continue
            related.append(child)
            parents.append(child["id"])
            selected_ids.add(child["id"])

    # Read only events committed with this projection. Updates keep an item's first position.
    turn_ids = {row["routerTurnThreadId"] for row in [thread, *related] if row.get("routerTurnThreadId")}
    journal = await store.router_history([*parents, *sorted(turn_ids - selected_ids)], int(snapshot["cursor"]))

    def in_history(item: dict) -> bool:
        return item.get("threadId") in selected_ids or any(
            linked_id in selected_ids for linked_id in item.get("threadIds", [])
        )

    items = {item["id"]: item for item in journal if in_history(item)}
    for item in snapshot["routerTimeline"]:
        if in_history(item):
            items[item["id"]] = item
    proposals = state.get("proposals", {})
    return {
        "thread": thread,
        "relatedThreads": related,
        "routerTimeline": [_reconcile_approval(item, proposals) for item in items.values()],
    }
