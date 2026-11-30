from copy import deepcopy
from datetime import UTC, datetime, timedelta

import pytest
import httpx
from fastapi import FastAPI
from kubernetes import client
from kubernetes.client.exceptions import ApiException

from app.action_routes import ExecutorPreviewClient, router
from app.actions import ApprovalService, ScaleActionExecutor, verify_proposal
from app.auth import Operator, require_operator
from app.console import enqueue
from app.executor import create_executor_app
from app.remediation import InClusterRemediationAdapter, RemediationAction
from app.store import Store


def template(image: str = "registry.local/order-api:current") -> client.V1PodTemplateSpec:
    return client.V1PodTemplateSpec(spec=client.V1PodSpec(containers=[
        client.V1Container(name="telemetry", image="registry.local/telemetry:stable"),
        client.V1Container(name="order-api", image=image, resources=client.V1ResourceRequirements(
            requests={"memory": "192Mi"}, limits={"memory": "256Mi", "cpu": "500m"},
        )),
    ]))


def deployment(name: str, replicas: int) -> client.V1Deployment:
    return client.V1Deployment(
        metadata=client.V1ObjectMeta(
            namespace="demo-app", name=name, uid=f"{name}-uid", resource_version="42", generation=2,
            annotations={"deployment.kubernetes.io/revision": "4"},
        ),
        spec=client.V1DeploymentSpec(
            selector=client.V1LabelSelector(match_labels={"app": name}),
            template=template(), replicas=replicas,
        ),
        status=client.V1DeploymentStatus(
            replicas=replicas, updated_replicas=replicas, available_replicas=replicas, ready_replicas=replicas,
            observed_generation=2,
        ),
    )


def replica_set(revision: int, image: str, *, owner_uid: str = "order-api-uid") -> client.V1ReplicaSet:
    name = f"order-api-history-{revision}"
    return client.V1ReplicaSet(
        metadata=client.V1ObjectMeta(
            namespace="demo-app", name=name, uid=f"rs-{revision}",
            annotations={"deployment.kubernetes.io/revision": str(revision)},
            owner_references=[client.V1OwnerReference(
                api_version="apps/v1", kind="Deployment", name="order-api", uid=owner_uid, controller=True,
            )],
        ),
        spec=client.V1ReplicaSetSpec(
            selector=client.V1LabelSelector(match_labels={"app": "order-api"}), template=template(image),
        ),
    )


class FakeApps:
    def __init__(self):
        self.deployments = {"order-api": deployment("order-api", 2), "redis-store": deployment("redis-store", 0)}
        self.replica_sets = [
            replica_set(2, "registry.local/order-api:older"),
            replica_set(3, "registry.local/order-api:previous"),
            replica_set(4, "registry.local/order-api:current"),
        ]
        self.patches: list[tuple[str, str | None, list[dict]]] = []
        self.spec_mutation = False
        self.apply_response_lost = False

    def read_namespaced_deployment(self, name, namespace, **_):
        assert namespace == "demo-app"
        return deepcopy(self.deployments[name])

    def list_namespaced_replica_set(self, namespace, **options):
        assert namespace == "demo-app"
        if "_continue" not in options:
            return client.V1ReplicaSetList(
                items=deepcopy(self.replica_sets[:1]), metadata=client.V1ListMeta(_continue="next-page"),
            )
        assert options["_continue"] == "next-page"
        return client.V1ReplicaSetList(items=deepcopy(self.replica_sets[1:]), metadata=client.V1ListMeta())

    def patch_namespaced_deployment(self, name, namespace, patch, **options):
        assert name == "order-api"
        return self._patch(name, namespace, patch, **options)

    def patch_namespaced_deployment_scale(self, name, namespace, patch, **options):
        assert name == "redis-store"
        deployment = self._patch(name, namespace, patch, **options)
        return client.V1Scale(
            metadata=deployment.metadata, spec=client.V1ScaleSpec(replicas=deployment.spec.replicas),
        )

    def _patch(self, name, namespace, patch, *, dry_run=None, **options):
        assert namespace == "demo-app" and options["_content_type"] == "application/json-patch+json"
        self.patches.append((name, dry_run, patch))
        result = deepcopy(self.deployments[name])
        assert patch[0] == {"op": "test", "path": "/metadata/uid", "value": result.metadata.uid}
        assert patch[1] == {"op": "test", "path": "/metadata/resourceVersion",
                            "value": result.metadata.resource_version}
        after = patch[-1]["value"]
        path = patch[-1]["path"]
        if path == "/spec/replicas":
            assert name == "redis-store" and result.spec.replicas == 0
            assert patch[2:] == [{"op": "add", "path": "/spec/replicas", "value": 1}]
            result.spec.replicas = after
        else:
            assert patch[-2]["op"] == "test"
            assert patch[-1]["op"] == "replace" and patch[-1]["path"] == patch[-2]["path"]
            before = patch[-2]["value"]
            prefix = "/spec/template/spec/containers/1"
            assert len(patch) == 5 and patch[2] == {"op": "test", "path": f"{prefix}/name", "value": "order-api"}
            container = result.spec.template.spec.containers[1]
            if path == f"{prefix}/resources/limits/memory":
                assert container.resources.limits["memory"] == before
                container.resources.limits["memory"] = "1Gi" if after == "1024Mi" else after
            else:
                assert path == f"{prefix}/image"
                assert container.image == before
                container.image = after
        if self.spec_mutation:
            result.spec.template.spec.containers[0].image = "registry.local/telemetry:changed-by-webhook"
        if dry_run is None:
            result.metadata.resource_version = "43"
            result.metadata.generation += 1
            self.deployments[name] = result
            if self.apply_response_lost:
                raise ApiException(status=504)
        return deepcopy(result)


async def test_memory_limit_uses_cas_and_waits_for_updated_replicas():
    apps = FakeApps()
    adapter = InClusterRemediationAdapter(apps)
    action = await adapter.prepare("increase_memory_limit", memory_mib=1024)
    assert (action.namespace, action.deployment, action.before, action.after) == (
        "demo-app", "order-api", "256Mi", "1024Mi",
    )
    assert RemediationAction.from_document(action.document()) == action
    assert await adapter.reconcile(action) == "unchanged"
    diff = await adapter.dry_run(action)
    assert diff[-2:] == (
        {"kind": "delete", "text": '              memory: "256Mi"'},
        {"kind": "add", "text": '              memory: "1024Mi"'},
    )
    assert [request[1] for request in apps.patches] == ["All"]
    assert await adapter.apply(action) == "applied"
    assert await adapter.reconcile(action) == "desired"
    assert await adapter.apply(action) == "already_desired"
    assert [request[1] for request in apps.patches] == ["All", "All", None]
    current = apps.deployments["order-api"]
    container = current.spec.template.spec.containers[1]
    assert container.resources.requests == {"memory": "192Mi"}
    assert container.resources.limits == {"cpu": "500m", "memory": "1Gi"}
    assert await adapter.wait_ready(action, 0) is False
    current.status.observed_generation = current.metadata.generation
    current.status.updated_replicas = 1
    assert await adapter.wait_ready(action, 0) is False
    current.status.updated_replicas = 2
    assert await adapter.wait_ready(action, 0) is True


@pytest.mark.parametrize("requested", [None, 128, 256, 8192, True, "1024"])
async def test_memory_bound_and_strict_integer(requested):
    apps = FakeApps()
    adapter = InClusterRemediationAdapter(apps)
    with pytest.raises(ValueError):
        await adapter.prepare("increase_memory_limit", memory_mib=requested)
    assert apps.patches == []


async def test_rollback_uses_previous_owned_replica_set_and_respects_expiry():
    apps = FakeApps()
    apps.replica_sets.insert(0, replica_set(3, "registry.local/unowned:untrusted", owner_uid="other-deployment"))
    adapter = InClusterRemediationAdapter(apps)
    action = await adapter.prepare("rollback_image")
    assert action.after == "registry.local/order-api:previous"
    assert action.rollback_source.revision == 3
    assert RemediationAction.from_document(action.document()) == action
    with pytest.raises(ValueError, match="expired"):
        await adapter.apply(action, expires_at=datetime.now(UTC) - timedelta(seconds=1))
    assert apps.patches == []
    assert await adapter.apply(action, expires_at=datetime.now(UTC) + timedelta(minutes=1)) == "applied"
    updated = apps.deployments["order-api"].spec.template.spec.containers
    assert updated[0].image == "registry.local/telemetry:stable"
    assert updated[1].image == "registry.local/order-api:previous"
    assert updated[1].resources.limits["memory"] == "256Mi"


async def test_rollback_rejects_ambiguity_and_unverified_requested_image():
    apps = FakeApps()
    adapter = InClusterRemediationAdapter(apps)
    action = await adapter.prepare("rollback_image")
    tampered = RemediationAction.from_document({**action.document(), "after": "registry.local/order-api:arbitrary"})
    with pytest.raises(ValueError, match="verified prior revision"):
        await adapter.apply(tampered)
    apps.replica_sets.append(replica_set(3, "registry.local/order-api:duplicate"))
    with pytest.raises(ValueError, match="unique ReplicaSet"):
        await adapter.prepare("rollback_image")
    assert apps.patches == []


async def test_redis_only_recovers_zero_replicas_and_reconciles_lost_response():
    apps = FakeApps()
    adapter = InClusterRemediationAdapter(apps)
    action = await adapter.prepare("recover_redis")
    assert (action.deployment, action.before, action.after) == ("redis-store", 0, 1)
    apps.apply_response_lost = True
    with pytest.raises(ApiException, match="504"):
        await adapter.apply(action)
    assert await adapter.reconcile(action) == "desired"
    assert await adapter.apply(action) == "already_desired"
    with pytest.raises(ValueError, match="zero replicas"):
        await adapter.prepare("recover_redis")
    assert [request[1] for request in apps.patches] == ["All", None]


async def test_stale_resource_version_or_replacement_never_writes():
    apps = FakeApps()
    adapter = InClusterRemediationAdapter(apps)
    action = await adapter.prepare("recover_redis")
    current = apps.deployments["redis-store"]
    current.metadata.resource_version = "45"
    assert await adapter.reconcile(action) == "stale"
    with pytest.raises(ValueError, match="changed after approval"):
        await adapter.apply(action)
    current.metadata.resource_version = action.resource_version
    current.metadata.uid = "replacement-uid"
    current.spec.replicas = 1
    assert await adapter.reconcile(action) == "stale"
    with pytest.raises(ValueError, match="no longer present"):
        await adapter.wait_ready(action, 0)
    assert apps.patches == []


async def test_admission_change_blocks_apply_and_action_document_cannot_change_scope():
    apps = FakeApps()
    adapter = InClusterRemediationAdapter(apps)
    action = await adapter.prepare("increase_memory_limit", memory_mib=512)
    with pytest.raises(ValueError, match="Deployment identity"):
        RemediationAction.from_document({**action.document(), "namespace": "default"})
    with pytest.raises(ValueError, match="Unexpected remediation action fields"):
        RemediationAction.from_document({**action.document(), "patch": "/spec"})
    apps.spec_mutation = True
    with pytest.raises(ValueError, match="additional Deployment spec change"):
        await adapter.apply(action)
    assert [request[1] for request in apps.patches] == ["All"]


async def test_rollback_rejects_a_deployment_revision_that_does_not_match_the_live_image():
    apps = FakeApps()
    adapter = InClusterRemediationAdapter(apps)
    apps.deployments["order-api"].spec.template.spec.containers[1].image = "registry.local/order-api:unobserved"
    with pytest.raises(ValueError, match="live image does not match"):
        await adapter.prepare("rollback_image")
    assert apps.patches == []


async def test_live_remediation_has_scoped_preview_exact_approval_and_replan(tmp_path):
    store = Store(f"sqlite+aiosqlite:///{tmp_path / 'remediation.db'}")
    await store.open()
    apps = FakeApps()
    adapter = InClusterRemediationAdapter(apps)
    scale_unused = object()
    token = "s" * 32
    try:
        async with store.change() as change:
            order = enqueue(change, target="order-api", objective="investigate", alert_name="OOMKilled")
            redis = enqueue(change, target="redis-store", objective="investigate", alert_name="RedisUnavailable")
            for thread in change.snapshot["threads"]:
                thread["status"] = "resolved"
            change.touch()

        executor_app = create_executor_app(store=store, adapter=scale_unused, remediation_adapter=adapter, token=token)
        operator_app = FastAPI()
        operator_app.dependency_overrides[require_operator] = lambda: Operator("operator", frozenset({"operator"}))
        operator_app.include_router(router, prefix="/api/v1")

        async with executor_app.router.lifespan_context(executor_app), httpx.AsyncClient(
            transport=httpx.ASGITransport(app=executor_app), base_url="http://executor",
        ) as internal, httpx.AsyncClient(
            transport=httpx.ASGITransport(app=operator_app), base_url="http://control-plane",
        ) as public:
            preview = ExecutorPreviewClient("http://executor", token, internal)
            approvals = ApprovalService(store, preview, preview, preview)
            operator_app.state.approvals = approvals
            worker = ScaleActionExecutor(store, scale_unused, adapter)
            memory = {"kind": "increase_memory_limit", "memoryMiB": 1024}
            order_path, redis_path = f"/api/v1/threads/{order}", f"/api/v1/threads/{redis}"
            assert (await internal.post("/internal/remediation/preview", json=memory)).status_code == 401
            assert (await public.post(order_path + "/remediation-proposals", json={
                **memory, "memoryMiB": "1024",
            })).status_code == 422
            assert (await public.post(redis_path + "/remediation-proposals", json=memory)).status_code == 409

            proposed = await public.post(order_path + "/remediation-proposals", json=memory)
            assert proposed.status_code == 201
            proposal_id = proposed.json()["proposalId"]
            assert proposed.json()["status"] == "pending"
            assert [entry[1] for entry in apps.patches] == ["All"]
            pending = next(item["pendingApproval"] for item in (await store.snapshot())["threads"]
                           if item["id"] == order)
            assert pending["resolutionType"] == "patch_limit" and pending["memoryLimit"] == "1024Mi"
            assert not await worker.run_one()
            rejected = await public.post(order_path + "/reject", json={
                "proposalId": proposal_id, "instruction": "请检查 redis 依赖，并优先分析现有日志。",
            })
            assert rejected.status_code == 202
            snapshot = await store.snapshot()
            replan = [thread for thread in snapshot["threads"] if thread.get("parentThreadId") == order]
            assert len(replan) == 1 and replan[0]["target"] == "order-api" and replan[0]["status"] == "queued"
            assert "优先分析现有日志" in replan[0]["objective"]
            assert (await public.post(order_path + "/approve", json={"proposalId": proposal_id})).status_code == 409

            record = await approvals.propose_remediation(
                redis, "recover_redis", "trusted-diagnostics",
            )
            assert verify_proposal(record)
            assert not verify_proposal({**record, "action": {**record["action"], "resourceVersion": "changed"}})
            assert (await public.post(redis_path + "/approve", json={"proposalId": record["id"]})).status_code == 202
            # Simulate lost response and a controller that has already rolled out the recovered replica.
            live = apps.deployments["redis-store"]
            live.status = client.V1DeploymentStatus(
                replicas=1, updated_replicas=1, available_replicas=1, ready_replicas=1, observed_generation=3,
            )
            apps.apply_response_lost = True
            assert await worker.run_one()
            assert apps.deployments["redis-store"].spec.replicas == 1
            assert [entry[1] for entry in apps.patches] == ["All", "All", "All", None]
            saved = await store.snapshot()
            completed = next(thread for thread in saved["threads"] if thread["id"] == redis)
            assert completed["status"] == "resolved" and "健康复查通过" in completed["postMortem"]
            redis_audit = [row for row in saved["auditLogs"] if row["thread"] == redis]
            assert {(row["target"], row["decision"]) for row in redis_audit} == {
                ("demo-app/redis-store", "approved"), ("demo-app/redis-store", "completed"),
            }
    finally:
        await store.close()
