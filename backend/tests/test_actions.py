from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import Mock

from fastapi import FastAPI
import httpx
import pytest

from app.actions import (
    ApprovalService,
    InClusterScaleExecutorAdapter,
    ScaleActionExecutor,
    ScaleProposal,
    ScaleTarget,
    verify_proposal,
)
from sqlalchemy import select

from app.store import Store, projection
from app.action_routes import ExecutorPreviewClient, router
from app.auth import Operator, require_operator
from app.executor import create_executor_app


class FakeScaleAdapter:
    def __init__(self):
        self.target = ScaleTarget("demo-app", "order-api", "uid-current", "rv-1", 1)
        self.applies = 0
        self.dry_runs = 0
        self.ready = True
        self.fail_apply_after_commit = False

    async def get_scale_target(self, namespace, deployment):
        assert (namespace, deployment) == ("demo-app", "order-api")
        return self.target

    async def dry_run_scale(self, proposal):
        self.dry_runs += 1
        assert proposal.namespace == "demo-app"
        assert proposal.deployment == "order-api"
        return (
            {"kind": "context", "text": "metadata.name: order-api"},
            {"kind": "delete", "text": "replicas: 1"},
            {"kind": "add", "text": f"replicas: {proposal.desired_replicas}"},
        )

    async def apply_scale(self, proposal):
        assert self.target.uid == proposal.target_uid
        assert self.target.resource_version == proposal.resource_version
        assert self.target.replicas == proposal.current_replicas
        self.applies += 1
        self.target = ScaleTarget(
            "demo-app", "order-api", "uid-current", "rv-2", proposal.desired_replicas,
        )
        if self.fail_apply_after_commit:
            self.fail_apply_after_commit = False
            raise TimeoutError("simulated lost API response after apply")

    async def wait_ready(self, proposal, timeout_seconds):
        assert timeout_seconds in {0, 60}
        return self.ready


async def service(tmp_path, adapter=None):
    store = Store(f"sqlite+aiosqlite:///{tmp_path / 'approval.db'}")
    await store.open()
    cluster = adapter or FakeScaleAdapter()
    async with store.change() as change:
        thread = {
            "id": "T-scale", "namespace": "demo-app", "target": "order-api",
            "workerId": "Worker-01", "alertName": "HighCPU", "status": "pending_approval",
            "pendingApproval": None, "steps": [], "durationMs": 0, "totalTokens": 0,
            "metricsProfile": {"cpuSeries": [], "memorySeries": [], "errorSeries": [], "labels": [], "limitMi": 0},
        }
        change.snapshot["threads"].append(thread)
        change.emit("thread.updated", thread, thread["id"])
        timeline = {
            "id": "dispatch:T-scale", "kind": "dispatch", "threadId": "T-scale",
            "workerId": "Worker-01", "reused": False, "timestamp": "20:00",
            "text": "已委派 order-api 观测。",
        }
        change.snapshot["routerTimeline"].append(timeline)
        change.emit("router.item", timeline, "T-scale")
    approvals = ApprovalService(store, cluster, cluster)
    executor = ScaleActionExecutor(store, cluster)
    return store, cluster, approvals, executor


async def full_state(store):
    async with store.engine.connect() as connection:
        return await connection.scalar(select(projection.c.state).where(projection.c.id == 1))


async def test_scale_proposal_is_previewed_bound_approved_once_and_audited(tmp_path):
    store, adapter, approvals, executor = await service(tmp_path)
    try:
        proposal = await approvals.propose_scale("T-scale", 3, "operator-17")
        assert proposal["status"] == "pending"
        assert proposal["namespace"] == "demo-app"
        assert proposal["deployment"] == "order-api"
        assert proposal["resourceVersion"] == "rv-1"
        assert adapter.dry_runs == 1
        assert proposal["yamlDiff"][-1]["text"] == "replicas: 3"
        assert verify_proposal(proposal)

        accepted = await approvals.approve("T-scale", proposal["id"], "operator-17")
        assert accepted == {"accepted": True, "requestId": proposal["id"]}
        assert await approvals.approve("T-scale", proposal["id"], "operator-17") == accepted
        with pytest.raises(ValueError, match="no longer valid"):
            await approvals.approve("T-scale", proposal["id"], "another-operator")

        assert await executor.run_one()
        assert adapter.applies == 1
        assert adapter.target.replicas == 3
        saved = await full_state(store)
        thread = next(item for item in saved["snapshot"]["threads"] if item["id"] == "T-scale")
        assert thread["status"] == "resolved"
        assert thread["pendingApproval"] is None
        assert "健康复查通过" in thread["postMortem"]
        assert [step["roleType"] for step in thread["steps"]] == ["human", "verify"]
        assert thread["steps"][-1]["toolCall"]["output"]["ready"] is True
        assert next(item for item in saved["snapshot"]["auditLogs"] if item["decision"] == "completed")
        assert saved["snapshot"]["routerTimeline"][-1]["status"] == "approved"
    finally:
        await store.close()


@pytest.mark.parametrize("namespace,deployment,replicas", [
    ("monitoring", "order-api", 2), ("demo-app", "redis-store", 2),
    ("demo-app", "order-api", 0), ("demo-app", "order-api", 4),
])
async def test_scale_proposal_rejects_out_of_policy_targets(tmp_path, namespace, deployment, replicas):
    store, adapter, approvals, _ = await service(tmp_path)
    adapter.target = ScaleTarget(namespace, deployment, "uid", "rv", 1)
    try:
        with pytest.raises(ValueError):
            await approvals.propose_scale("T-scale", replicas, "operator")
        assert adapter.dry_runs == 0
    finally:
        await store.close()


async def test_scale_approval_rejects_stale_version_and_resource_uid(tmp_path):
    store, adapter, approvals, executor = await service(tmp_path)
    try:
        proposal = await approvals.propose_scale("T-scale", 2, "operator")
        await approvals.approve("T-scale", proposal["id"], "operator")
        adapter.target = ScaleTarget("demo-app", "order-api", "uid-replaced", "rv-2", 1)
        assert await executor.run_one()
        assert adapter.applies == 0
        saved = (await full_state(store))["proposals"][proposal["id"]]
        assert saved["status"] == "stale"
        timeline = (await store.snapshot())["routerTimeline"]
        approval = next(item for item in timeline if item["id"] == "approval:" + proposal["id"])
        assert approval["status"] == "rejected"
    finally:
        await store.close()


async def test_scale_executor_reconciles_uncertain_apply_without_duplicate_mutation(tmp_path):
    adapter = FakeScaleAdapter()
    adapter.fail_apply_after_commit = True
    store, adapter, approvals, executor = await service(tmp_path, adapter)
    try:
        proposal = await approvals.propose_scale("T-scale", 2, "operator")
        await approvals.approve("T-scale", proposal["id"], "operator")
        assert await executor.run_one()
        assert adapter.applies == 1
        saved = (await full_state(store))["proposals"][proposal["id"]]
        assert saved["status"] == "completed"
        assert saved["executionDetail"] == "approved desired state observed after uncertain apply"
    finally:
        await store.close()


async def test_proposal_hash_detects_mutated_approval_payload():
    now = datetime.now(UTC)
    proposal = ScaleProposal(
        id="proposal-1", thread_id="T-1", actor="operator", namespace="demo-app",
        deployment="order-api", target_uid="uid", resource_version="rv",
        current_replicas=1, desired_replicas=2, created_at=now.isoformat(),
        expires_at=(now + timedelta(minutes=5)).isoformat(),
        yaml_diff=({"kind": "add", "text": "replicas: 2"},), digest="",
    )
    from app.actions import _proposal_digest

    document = proposal.document()
    document["digest"] = _proposal_digest(document)
    assert verify_proposal(document)
    document["desiredReplicas"] = 3
    assert not verify_proposal(document)


def test_kubernetes_adapter_uses_uid_and_resource_version_preconditions_for_dry_run():
    returned = SimpleNamespace(
        metadata=SimpleNamespace(namespace="demo-app", name="order-api", uid="uid-123", resource_version="rv-1"),
        spec=SimpleNamespace(replicas=2),
    )
    apps = Mock()
    apps.read_namespaced_deployment_scale.return_value = SimpleNamespace(
        metadata=SimpleNamespace(namespace="demo-app", name="order-api", uid="uid-123", resource_version="rv-1"),
        spec=SimpleNamespace(replicas=1),
    )
    apps.patch_namespaced_deployment_scale.return_value = returned
    adapter = InClusterScaleExecutorAdapter(apps, Mock(), Mock())
    now = datetime.now(UTC)
    proposal = ScaleProposal(
        id="proposal-123", thread_id="T-1", actor="operator",
        namespace="demo-app", deployment="order-api", target_uid="uid-123",
        resource_version="rv-1", current_replicas=1, desired_replicas=2,
        created_at=now.isoformat(), expires_at=(now + timedelta(minutes=5)).isoformat(),
        yaml_diff=(), digest="",
    )
    from app.actions import _proposal_digest
    proposal = ScaleProposal(**{
        **proposal.__dict__,
        "digest": _proposal_digest(proposal.document()),
    })

    import asyncio
    diff = asyncio.run(adapter.dry_run_scale(proposal))
    _, _, body = apps.patch_namespaced_deployment_scale.call_args.args
    kwargs = apps.patch_namespaced_deployment_scale.call_args.kwargs
    assert body["metadata"] == {
        "name": "order-api", "namespace": "demo-app", "uid": "uid-123", "resourceVersion": "rv-1",
    }
    assert body["spec"] == {"replicas": 2}
    assert kwargs["dry_run"] == "All"
    assert kwargs["_content_type"] == "application/merge-patch+json"
    assert diff[-1]["text"] == "spec.replicas: 2"


async def test_kubernetes_executor_refuses_changed_resource_version_before_patch(tmp_path):
    store, adapter, approvals, executor = await service(tmp_path)
    try:
        proposal = await approvals.propose_scale("T-scale", 2, "operator")
        await approvals.approve("T-scale", proposal["id"], "operator")
        adapter.target = ScaleTarget("demo-app", "order-api", "uid-current", "rv-changed", 1)
        assert await executor.run_one()
        assert adapter.applies == 0
    finally:
        await store.close()


async def test_approval_and_isolated_preview_round_trip(tmp_path):
    store, adapter, _, worker = await service(tmp_path)
    token = "a" * 32
    executor = create_executor_app(adapter=adapter, store=store, token=token)
    operator = FastAPI()
    operator.dependency_overrides[require_operator] = lambda: Operator("operator", frozenset({"operator"}))
    operator.include_router(router, prefix="/api/v1")
    async with executor.router.lifespan_context(executor):
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=executor), base_url="http://executor",
        ) as internal:
            assert (await internal.get("/internal/scale/target")).status_code == 401
            remote = ExecutorPreviewClient("http://executor", token, internal)
            operator.state.approvals = ApprovalService(store, remote, remote)
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=operator), base_url="http://operator",
            ) as public:
                path = "/api/v1/threads/T-scale"
                assert (await public.post(path + "/scale-proposals", json={"replicas": 4})).status_code == 422
                first = await public.post(path + "/scale-proposals", json={"replicas": 2})
                assert first.status_code == 201
                old_id = first.json()["proposalId"]
                rejected = await public.post(path + "/reject", json={"proposalId": old_id, "instruction": "try 3"})
                assert rejected.status_code == 202
                assert not await worker.run_one()
                assert (await store.snapshot())["threads"][0]["pendingApproval"] is None
                assert (await public.post(path + "/approve", json={"proposalId": old_id})).status_code == 409
                new = await public.post(path + "/scale-proposals", json={"replicas": 3})
                assert new.status_code == 201
                proposal_id = new.json()["proposalId"]
                assert proposal_id != old_id
                accepted = await public.post(path + "/approve", json={"proposalId": proposal_id})
                assert accepted.status_code == 202
                assert await worker.run_one()
                assert adapter.applies == 1
                assert adapter.target.replicas == 3
                decisions = {row["decision"] for row in (await store.snapshot())["auditLogs"]}
                assert {"rejected", "approved", "completed"} <= decisions
    await store.close()


async def test_expired_proposal_is_removed_from_pending_view(tmp_path, monkeypatch):
    store, _, approvals, worker = await service(tmp_path)
    try:
        proposal = await approvals.propose_scale("T-scale", 2, "operator")

        class Later(datetime):
            @classmethod
            def now(cls, tz):
                return datetime.fromisoformat(proposal["expiresAt"]) + timedelta(seconds=1)

        monkeypatch.setattr("app.actions.datetime", Later)
        await worker.expire_pending()
        snapshot = await store.snapshot()
        assert snapshot["threads"][0]["pendingApproval"] is None
        assert snapshot["routerTimeline"][-1]["status"] == "rejected"
        assert snapshot["auditLogs"][0]["decision"] == "expired"
        with pytest.raises(ValueError, match="no longer valid"):
            await approvals.approve("T-scale", proposal["id"], "operator")
    finally:
        await store.close()


async def test_reject_with_remediation_instruction_generates_replacement_proposal(tmp_path):
    store, _, approvals, _ = await service(tmp_path)
    try:
        first = await approvals.propose_scale("T-scale", 2, "operator")
        rejected = await approvals.reject("T-scale", first["id"], "operator", "保留镜像，将副本调整至3个副本")
        assert rejected["accepted"] is True
        snapshot = await store.snapshot()
        thread = next(item for item in snapshot["threads"] if item["id"] == "T-scale")
        assert thread["status"] == "pending_approval"
        assert thread["pendingApproval"] is not None
        assert thread["pendingApproval"]["id"] != first["id"]
        assert thread["pendingApproval"]["yamlDiff"][-1]["text"] == "replicas: 3"
    finally:
        await store.close()


async def test_custom_policy_file_supports_custom_namespace_and_bounds(tmp_path, monkeypatch):
    import json
    from app.policy import ClusterPolicy, WorkloadRule

    policy_path = tmp_path / "policy.json"
    policy_path.write_text(json.dumps({
        "namespace": "shop-prod",
        "workloads": [{
            "name": "checkout-api",
            "aliases": ["结账服务"],
            "allowScale": True,
            "minReplicas": 1,
            "maxReplicas": 5,
            "allowMemoryLimit": True,
            "minMemoryMiB": 256,
            "maxMemoryMiB": 4096,
            "allowRollback": True,
        }],
    }), encoding="utf-8")
    monkeypatch.setenv("PODPOND_POLICY_FILE", str(policy_path))
    custom_policy = ClusterPolicy(
        namespace="shop-prod",
        workloads={
            "checkout-api": WorkloadRule(
                name="checkout-api", aliases=("结账服务",), allow_scale=True,
                min_replicas=1, max_replicas=5, allow_memory_limit=True,
                min_memory_mib=256, max_memory_mib=4096, allow_rollback=True,
            ),
        },
    )

    class CustomScaleAdapter:
        def __init__(self):
            self.target = ScaleTarget("shop-prod", "checkout-api", "uid-shop", "rv-1", 1)
            self.applies = 0

        async def get_scale_target(self, namespace, deployment):
            assert (namespace, deployment) == ("shop-prod", "checkout-api")
            return self.target

        async def dry_run_scale(self, proposal):
            assert (proposal.namespace, proposal.deployment) == ("shop-prod", "checkout-api")
            return (
                {"kind": "delete", "text": f"replicas: {proposal.current_replicas}"},
                {"kind": "add", "text": f"replicas: {proposal.desired_replicas}"},
            )

        async def apply_scale(self, proposal):
            self.applies += 1
            self.target = ScaleTarget("shop-prod", "checkout-api", "uid-shop", "rv-2", proposal.desired_replicas)

        async def wait_ready(self, proposal, timeout_seconds):
            return True

    store = Store(f"sqlite+aiosqlite:///{tmp_path / 'custom_policy.db'}")
    await store.open()
    adapter = CustomScaleAdapter()
    token = "c" * 32
    try:
        async with store.change() as change:
            change.snapshot["threads"].append({
                "id": "T-shop", "namespace": "shop-prod", "target": "checkout-api",
                "workerId": "Worker-01", "alertName": "HighTraffic", "status": "resolved",
                "pendingApproval": None, "steps": [], "durationMs": 0, "totalTokens": 0,
                "metricsProfile": {"cpuSeries": [], "memorySeries": [], "errorSeries": [], "labels": [], "limitMi": 0},
            })
            change.touch()
        executor = create_executor_app(adapter=adapter, store=store, token=token, policy=custom_policy)
        operator = FastAPI()
        operator.dependency_overrides[require_operator] = lambda: Operator("operator", frozenset({"operator"}))
        operator.include_router(router, prefix="/api/v1")
        async with executor.router.lifespan_context(executor):
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=executor), base_url="http://executor",
            ) as internal:
                remote = ExecutorPreviewClient("http://executor", token, internal, policy=custom_policy)
                operator.state.approvals = ApprovalService(store, remote, remote, policy=custom_policy)
                worker = ScaleActionExecutor(store, adapter, policy=custom_policy)
                async with httpx.AsyncClient(
                    transport=httpx.ASGITransport(app=operator), base_url="http://operator",
                ) as public:
                    assert (await public.post(
                        "/api/v1/threads/T-shop/scale-proposals",
                        json={"replicas": 6, "deployment": "checkout-api"},
                    )).status_code == 422
                    res = await public.post(
                        "/api/v1/threads/T-shop/scale-proposals",
                        json={"replicas": 5, "deployment": "checkout-api"},
                    )
                    assert res.status_code == 201
                    proposal_id = res.json()["proposalId"]
                    assert (await public.post(
                        "/api/v1/threads/T-shop/approve", json={"proposalId": proposal_id},
                    )).status_code == 202
                    assert await worker.run_one()
                    assert adapter.applies == 1 and adapter.target.replicas == 5
    finally:
        await store.close()
