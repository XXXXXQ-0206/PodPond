import pytest

from app.actions import ApprovalService
from app.main import create_app
from app.remediation import RemediationAction, RollbackSource
from app.router_intent import (
    APPROVAL_ERROR,
    CLARIFY_ERROR,
    FOLLOW_UP_ERROR,
    MEMORY_LIMIT_ERROR,
    MEMORY_TARGET_ERROR,
    PREVIEW_ERROR,
    REDIS_TARGET_ERROR,
    ROLLBACK_TARGET_ERROR,
    SCALE_COUNT_ERROR,
    SCALE_TARGET_ERROR,
    TASK_LIMIT_ERROR,
    UNKNOWN_TARGET_ERROR,
    RouterMessageRejected,
    plan_action_preview,
    plan_message,
    plan_scale_preview,
)
from test_actions import FakeScaleAdapter
from test_console_api import OPERATOR, client_for, config

NAMESPACE = "demo-app"
ORDER = "T-101"
REDIS = "T-102"


def thread(identifier, target, status="resolved", **fields):
    return {
        "id": identifier, "target": target, "namespace": NAMESPACE, "status": status,
        "pendingApproval": None, **fields,
    }


def snapshot(threads=(), timeline=()):
    return {
        "pods": [{"name": name + "-pod", "namespace": NAMESPACE, "deployment": name}
                 for name in ("order-api", "redis-store", "ingress")],
        "threads": list(threads), "routerTimeline": list(timeline),
    }


def turn(actor, identifiers):
    return {"kind": "message", "role": "user", "actor": actor,
            "threadId": identifiers[0], "threadIds": list(identifiers)}


class FakeRemediationService(FakeScaleAdapter):
    def __init__(self):
        super().__init__()
        self.previews = []

    async def preview_remediation(self, kind, *, memory_mib=None):
        self.previews.append((kind, memory_mib))
        if kind == "increase_memory_limit":
            action = RemediationAction("increase_memory_limit", NAMESPACE, "order-api", "uid-current", "rv-1",
                                       "512Mi", f"{memory_mib}Mi")
            diff = ({"kind": "delete", "text": 'memory: "512Mi"'},
                    {"kind": "add", "text": f'memory: "{memory_mib}Mi"'})
            return action, diff
        if kind == "rollback_image":
            action = RemediationAction("rollback_image", NAMESPACE, "order-api", "uid-current", "rv-1",
                                       "order-api:v2", "order-api:v1", RollbackSource("rs-1", "rs-uid-1", 1))
            diff = ({"kind": "delete", "text": "image: order-api:v2"},
                    {"kind": "add", "text": "image: order-api:v1"})
            return action, diff
        action = RemediationAction("recover_redis", NAMESPACE, "redis-store", "redis-uid", "rv-2", 0, 1)
        diff = ({"kind": "delete", "text": "replicas: 0"}, {"kind": "add", "text": "replicas: 1"})
        return action, diff


@pytest.mark.parametrize(("message", "expected"), [
    ("看下 Redis 的日志和事件", [("redis-store", "logs"), ("redis-store", "events")]),
    ("查看 Redis 的日志和事件，也核对 order-api 的就绪状态",
     [("redis-store", "logs"), ("redis-store", "events"), ("order-api", "readiness")]),
    ("检查 Redis、order-api 的日志及 事件",
     [("redis-store", "logs"), ("redis-store", "events"), ("order-api", "logs"), ("order-api", "events")]),
    ("看一下集群整体健康和事件", [(NAMESPACE, "readiness"), (NAMESPACE, "events")]),
    ("查看 Redis 日志。也看 Redis 的日志。", [("redis-store", "logs")]),
    ("查看 order-api 的重启次数和回滚历史", [("order-api", "readiness"), ("order-api", "rollout")]),
    ("查看订单服务的日志，同时看下 Redis", [("order-api", "logs"), ("redis-store", "readiness")]),
    ("全面排查 order-api", [
        ("order-api", "readiness"), ("order-api", "events"), ("order-api", "logs"),
        ("order-api", "rollout"), ("order-api", "endpoints"), ("order-api", "metrics"),
    ]),
    ("全面排查 order-api 和 Redis", [
        ("order-api", "readiness"), ("order-api", "events"), ("order-api", "logs"), ("order-api", "metrics"),
        ("redis-store", "readiness"), ("redis-store", "events"), ("redis-store", "logs"), ("redis-store", "metrics"),
    ]),
    ("全面检查集群异常原因", [
        (NAMESPACE, "readiness"), (NAMESPACE, "events"), (NAMESPACE, "logs"), (NAMESPACE, "metrics"),
    ]),
])
def test_router_preserves_all_unique_observations_in_their_workload_scope(message, expected):
    tasks = plan_message(message, snapshot(), NAMESPACE)
    assert [(task.target, task.observation) for task in tasks] == expected
    assert all(task.parent_id is None for task in tasks)


def test_router_explicit_context_supports_resolved_incidents_and_respects_explicit_workload():
    data = snapshot((thread(ORDER, "order-api"), thread(REDIS, "redis-store", "running")))
    tasks = plan_message("继续查看刚才那个服务的日志和事件", data, NAMESPACE, context_thread_id=ORDER)
    assert [(task.target, task.observation, task.parent_id) for task in tasks] == [
        ("order-api", "logs", ORDER), ("order-api", "events", ORDER),
    ]
    selected, = plan_message("查看近期日志", data, NAMESPACE, context_thread_id=ORDER)
    assert selected.parent_id == ORDER
    fresh, = plan_message("查看 Redis 的近期事件", data, NAMESPACE, context_thread_id=ORDER)
    assert fresh.target == "redis-store" and fresh.parent_id is None
    # Explicit follow-up phrase naming another workload without a running thread creates a new task instead of failing.
    fresh_with_prefix, = plan_message("再看看 ingress 的日志", data, NAMESPACE, context_thread_id=ORDER)
    assert fresh_with_prefix.target == "ingress" and fresh_with_prefix.observation == "logs" and fresh_with_prefix.parent_id is None
    explicit, = plan_message(f"继续核对 {REDIS} 的健康", data, NAMESPACE, context_thread_id=ORDER)
    assert explicit.target == "redis-store" and explicit.parent_id == REDIS


def test_router_recent_context_is_actor_scoped_and_does_not_guess_after_multi_target_turn():
    data = snapshot((thread(ORDER, "order-api"), thread(REDIS, "redis-store", "running")),
                    (turn("alice", [ORDER]), turn("bob", [REDIS])))
    task, = plan_message("查看刚才那个服务的事件", data, NAMESPACE, actor="alice")
    assert task.parent_id == ORDER
    task, = plan_message("查看刚才那个服务的事件", data, NAMESPACE, actor="bob")
    assert task.parent_id == REDIS
    with pytest.raises(RouterMessageRejected, match=FOLLOW_UP_ERROR):
        plan_message("查看刚才那个服务的事件", data, NAMESPACE, actor="charlie")
    data["routerTimeline"].append(turn("alice", [ORDER, REDIS]))
    for message in ("查看刚才那个服务的事件", "继续查看日志"):
        with pytest.raises(RouterMessageRejected, match=FOLLOW_UP_ERROR):
            plan_message(message, data, NAMESPACE, actor="alice")


@pytest.mark.parametrize(("message", "reason"), [
    ("最近怎么样", CLARIFY_ERROR),
    ("检查 payments-api 的日志", UNKNOWN_TARGET_ERROR),
    ("检查集群的 payments-api 日志", UNKNOWN_TARGET_ERROR),
    ("检查 Redis 和 order-api 和 ingress 的就绪、日志以及事件", TASK_LIMIT_ERROR),
    ("把 order-api 扩到 3 个副本", PREVIEW_ERROR),
    ("批准执行", APPROVAL_ERROR),
])
def test_router_clarifies_instead_of_dispatching_a_different_task(message, reason):
    with pytest.raises(RouterMessageRejected, match=reason):
        plan_message(message, snapshot(), NAMESPACE)


@pytest.mark.parametrize(("message", "reason"), [
    ("预览将 order-api 扩到 4 个副本", SCALE_COUNT_ERROR),
    ("预览将 order-api 扩到 2 或 3 个副本", SCALE_COUNT_ERROR),
    ("预览将 order-api 扩到 -3 个副本", SCALE_COUNT_ERROR),
    ("预览将 order-api 扩到 2-3 个副本", SCALE_COUNT_ERROR),
    ("准备 Redis 扩容到 3 个副本的方案", SCALE_TARGET_ERROR),
    ("不要扩容，准备扩到 3 个副本的方案", PREVIEW_ERROR),
    ("准备将 order-api 扩到 3 个副本并重启的方案", PREVIEW_ERROR),
    ("直接执行扩容到 3 个副本的方案", APPROVAL_ERROR),
])
def test_router_scale_preview_is_single_target_and_requires_supported_replica_count(message, reason):
    with pytest.raises(RouterMessageRejected, match=reason):
        plan_scale_preview(message, snapshot((thread(ORDER, "order-api"),)), NAMESPACE,
                           context_thread_id=ORDER)


@pytest.mark.parametrize(("message", "expected"), [
    ("准备将 order-api 内存上限提高到 1Gi 的方案", ("increase_memory_limit", ORDER, None, 1024)),
    ("预览把内存调整至 768Mi", ("increase_memory_limit", ORDER, None, 768)),
    ("准备回滚 order-api 镜像的提案", ("rollback_image", ORDER, None, None)),
    ("生成恢复 redis-store 副本的方案", ("recover_redis", REDIS, None, None)),
])
def test_router_action_preview_supports_remediation_proposals(message, expected):
    data = snapshot((thread(ORDER, "order-api"), thread(REDIS, "redis-store")))
    preview = plan_action_preview(message, data, NAMESPACE, context_thread_id=ORDER)
    assert preview is not None
    assert (preview.kind, preview.thread_id, preview.replicas, preview.memory_mib) == expected


@pytest.mark.parametrize(("message", "reason"), [
    ("准备将 order-api 内存调到 4Gi 的方案", MEMORY_LIMIT_ERROR),
    ("准备将 order-api 内存调到 512Mi-1Gi 的方案", MEMORY_LIMIT_ERROR),
    ("准备把 Redis 内存提高到 1Gi 的方案", MEMORY_TARGET_ERROR),
    ("准备回滚 Redis 镜像的方案", ROLLBACK_TARGET_ERROR),
    ("准备恢复 order-api 副本的方案", REDIS_TARGET_ERROR),
    ("准备把 redis-store 拉起来的方案", REDIS_TARGET_ERROR),
])
def test_router_action_preview_rejects_invalid_remediation_requests(message, reason):
    data = snapshot((thread(ORDER, "order-api"),))
    with pytest.raises(RouterMessageRejected, match=reason):
        plan_action_preview(message, data, NAMESPACE, context_thread_id=ORDER)


async def test_router_scale_preview_records_one_user_turn_and_leaves_deployment_unchanged(tmp_path):
    app = create_app(config(tmp_path))
    adapter = FakeScaleAdapter()
    async with client_for(app) as client:
        instance = app.state.console
        app.state.approvals = ApprovalService(instance.store, adapter, adapter)
        original, = await instance.submit(["核对 order-api 就绪"], "operator", target="order-api")
        async with instance.store.change() as change:
            change.snapshot["threads"][0]["status"] = "resolved"
            change.touch()
        text = "先准备扩到 3 个副本的方案"
        response = await client.post("router/tasks", headers=OPERATOR,
                                     json={"message": text, "contextThreadId": original})
        assert response.status_code == 202, response.text
        assert response.json() == {"threadIds": [original]}
        state = await instance.store.snapshot()
        assert [row["id"] for row in state["threads"]] == [original]
        assert state["threads"][0]["status"] == "pending_approval"
        assert state["threads"][0]["pendingApproval"]["yamlDiff"][-1]["text"] == "replicas: 3"
        turn_item, approval = state["routerTimeline"][-2:]
        assert turn_item["role"] == "user" and turn_item["text"] == text
        assert approval["kind"] == "approval"
        assert adapter.dry_runs == 1 and adapter.applies == 0 and adapter.target.replicas == 1


async def test_router_remediation_preview_via_natural_language(tmp_path):
    app = create_app(config(tmp_path))
    adapter = FakeRemediationService()
    async with client_for(app) as client:
        instance = app.state.console
        app.state.approvals = ApprovalService(instance.store, adapter, adapter, adapter)
        order_id, = await instance.submit(["核对 order-api 内存"], "operator", target="order-api")
        redis_id, = await instance.submit(["核对 redis-store 端点"], "operator", target="redis-store")
        async with instance.store.change() as change:
            for item in change.snapshot["threads"]:
                item["status"] = "resolved"
            change.touch()

        mem_msg = "帮我准备把 order-api 内存调到 1Gi 的方案"
        resp = await client.post("router/tasks", headers=OPERATOR,
                                 json={"message": mem_msg, "contextThreadId": order_id})
        assert resp.status_code == 202, resp.text
        assert resp.json() == {"threadIds": [order_id]}
        redis_msg = "准备恢复 redis-store 副本的方案"
        resp2 = await client.post("router/tasks", headers=OPERATOR,
                                  json={"message": redis_msg})
        assert resp2.status_code == 202, resp2.text
        assert resp2.json() == {"threadIds": [redis_id]}

        state = await instance.store.snapshot()
        threads = {row["id"]: row for row in state["threads"]}
        assert threads[order_id]["status"] == "pending_approval"
        assert threads[order_id]["pendingApproval"]["memoryLimit"] == "1024Mi"
        assert threads[redis_id]["status"] == "pending_approval"
        assert threads[redis_id]["pendingApproval"]["resolutionType"] == "restore_redis"
        assert adapter.previews == [("increase_memory_limit", 1024), ("recover_redis", None)]


async def test_router_context_is_carried_in_the_http_request(tmp_path):
    app = create_app(config(tmp_path))
    async with client_for(app) as client:
        instance = app.state.console
        original, = await instance.submit(["诊断 order-api"], "operator", target="order-api")
        async with instance.store.change() as change:
            change.snapshot["threads"][0]["status"] = "resolved"
            change.touch()
        message = "继续查看刚才那个服务的日志和事件"
        response = await client.post("router/tasks", headers=OPERATOR,
                                     json={"message": message, "contextThreadId": original})
        assert response.status_code == 202, response.text
        ids = response.json()["threadIds"]
        assert len(ids) == 2
        state = await instance.store.state()
        found = {row["id"]: row for row in state["snapshot"]["threads"]}
        assert all(found[item]["parentThreadId"] == original for item in ids)
        assert all(found[item]["target"] == "order-api" for item in ids)
        assert [state["jobs"][item]["observation"] for item in ids] == ["logs", "events"]
        assert sum(item.get("role") == "user" and item.get("text") == message
                   for item in state["snapshot"]["routerTimeline"]) == 1


def test_router_respects_custom_cluster_policy_aliases_and_bounds():
    from app.policy import ClusterPolicy, WorkloadRule

    policy = ClusterPolicy(
        namespace="shop-prod",
        workloads={
            "checkout-api": WorkloadRule(
                name="checkout-api", aliases=("结账服务",), allow_scale=True,
                min_replicas=1, max_replicas=5, allow_memory_limit=True,
                min_memory_mib=256, max_memory_mib=4096, allow_rollback=True,
            ),
        },
    )
    snap = {
        "pods": [{"name": "checkout-api-0", "namespace": "shop-prod", "deployment": "checkout-api"}],
        "threads": [{
            "id": "T-shop", "namespace": "shop-prod", "target": "checkout-api",
            "status": "resolved", "pendingApproval": None, "steps": [],
            "durationMs": 0, "totalTokens": 0, "outcome": None,
        }],
        "routerTimeline": [],
    }
    tasks = plan_message("查看结账服务的日志和指标", snap, "shop-prod", policy=policy)
    assert [(task.target, task.observation) for task in tasks] == [
        ("checkout-api", "logs"), ("checkout-api", "metrics"),
    ]
    scale = plan_action_preview("预览将结账服务扩到 5 个副本的方案", snap, "shop-prod", context_thread_id="T-shop", policy=policy)
    assert scale is not None and (scale.kind, scale.deployment, scale.replicas) == ("scale", "checkout-api", 5)
    mem = plan_action_preview("预览把结账服务内存调整到 3Gi 的方案", snap, "shop-prod", context_thread_id="T-shop", policy=policy)
    assert mem is not None and (mem.kind, mem.deployment, mem.memory_mib) == ("increase_memory_limit", "checkout-api", 3072)
