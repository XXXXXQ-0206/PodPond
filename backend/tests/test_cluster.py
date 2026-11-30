from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import Mock

import httpx
import pytest
from kubernetes import client
from kubernetes.client.exceptions import ApiException

from app.cluster import (
    MAX_LOG_BYTES,
    MAX_LOG_LINES,
    NAMESPACE,
    REQUEST_TIMEOUT,
    ClusterReader,
    ClusterUnavailable,
    ResourceNotFound,
    create_cluster,
)
from app.config import Settings


def metadata(name, namespace=NAMESPACE, **kwargs):
    return client.V1ObjectMeta(name=name, namespace=namespace, **kwargs)


def owner(name, kind):
    return client.V1OwnerReference(
        name=name, kind=kind, api_version="apps/v1", uid=name, controller=True,
    )


def pod(name="order-api-7db6-xyz", namespace=NAMESPACE, ready=False):
    return client.V1Pod(
        metadata=metadata(name, namespace, owner_references=[owner("order-api-7db6", "ReplicaSet")]),
        spec=client.V1PodSpec(
            containers=[
                client.V1Container(
                    name="api", image="registry.example/order:2",
                    resources=client.V1ResourceRequirements(limits={"memory": "256Mi"}),
                ),
            ],
            node_name="worker-2",
        ),
        status=client.V1PodStatus(
            phase="Running",
            container_statuses=[
                client.V1ContainerStatus(
                    name="api", ready=ready, restart_count=3, image="registry.example/order:2",
                    image_id="sha256:fixture",
                    state=client.V1ContainerState(
                        waiting=None if ready else client.V1ContainerStateWaiting(reason="CrashLoopBackOff"),
                    ),
                ),
            ],
        ),
    )


def event(name, target, namespace=NAMESPACE):
    return client.CoreV1Event(
        metadata=metadata(name, uid=f"uid-{name}"),
        involved_object=client.V1ObjectReference(kind="Pod", namespace=namespace, name=target),
        type="Warning",
        reason="BackOff",
        message="Container is restarting",
        event_time=datetime(2026, 11, 24, tzinfo=UTC),
    )


def page(*items, cursor=None):
    return SimpleNamespace(items=items, metadata=client.V1ListMeta(_continue=cursor))


@pytest.fixture
def kube():
    core, apps, api = Mock(), Mock(), Mock()
    core.list_namespaced_pod.return_value = page(pod())
    core.list_namespaced_event.return_value = page(event("restart", "order-api-7db6-xyz"))
    apps.list_namespaced_replica_set.return_value = page(SimpleNamespace(
        metadata=metadata("order-api-7db6", owner_references=[owner("order-api", "Deployment")]),
    ))
    apps.read_namespaced_deployment.side_effect = ApiException(status=404)
    return core, apps, api


async def test_snapshot_projects_pods_and_fetches_pages_only_in_demo_app(kube):
    core, apps, _ = kube
    core.list_namespaced_pod.side_effect = [
        page(pod(), cursor="next"),
        page(pod("projected-other-namespace", "monitoring")),
    ]
    core.list_namespaced_event.return_value = page(
        event("restart", "order-api-7db6-xyz"),
        event("foreign", "metrics-server", "monitoring"),
    )
    snapshot = await ClusterReader(*kube).snapshot()

    assert snapshot.pods == [{
        "name": "order-api-7db6-xyz", "deployment": "order-api", "namespace": NAMESPACE,
        "ready": "0/1", "status": "CrashLoopBackOff", "restarts": 3,
        "age": "—", "image": "registry.example/order:2", "cpu": "—", "memory": "—",
        "node": "worker-2", "replicaSet": "order-api-7db6",
    }]
    assert len(snapshot.events) == 1
    assert snapshot.events[0]["object"] == "pod/order-api-7db6-xyz"
    assert snapshot.events[0]["id"] == "uid-restart"
    assert core.list_namespaced_pod.call_args.kwargs["_continue"] == "next"
    for method in (core.list_namespaced_pod, core.list_namespaced_event, apps.list_namespaced_replica_set):
        assert all(call.args == (NAMESPACE,) for call in method.call_args_list)
        assert all(call.kwargs["_request_timeout"] == REQUEST_TIMEOUT for call in method.call_args_list)


async def test_observation_scopes_events_to_target_and_rejects_unknown_targets(kube):
    core, apps, _ = kube
    core.list_namespaced_event.return_value = page(
        event("restart", "order-api-7db6-xyz"), event("redis", "redis-store-54xyz"),
    )
    reader = ClusterReader(*kube)

    for target in ("monitoring/order-api", "../order-api", "order-api|.*"):
        with pytest.raises(ValueError):
            await reader.observe(target, "logs")
    with pytest.raises(ValueError):
        await reader.observe("order-api", "arbitrary")
    core.list_namespaced_pod.assert_not_called()

    report = await reader.observe("order-api", "events")
    assert report.resource_refs == ["order-api-7db6-xyz"]
    assert [item["id"] for item in report.output["events"]] == ["uid-restart"]

    with pytest.raises(ResourceNotFound):
        await reader.observe("secrets", "logs")
    apps.read_namespaced_deployment.assert_called_once_with(
        "secrets", NAMESPACE, _request_timeout=REQUEST_TIMEOUT,
    )
    core.read_namespaced_pod_log.assert_not_called()


async def test_zero_replica_deployment_returns_empty_observation(kube):
    _, apps, _ = kube
    apps.read_namespaced_deployment.side_effect = None
    apps.read_namespaced_deployment.return_value = SimpleNamespace(metadata=metadata("paused"))

    result = await ClusterReader(*kube).observe("paused", "readiness")

    assert result.output == {"pods": []}
    assert not result.resource_refs


async def test_tool_targets_include_zero_replica_deployments_in_demo_app(kube):
    _, apps, _ = kube
    apps.list_namespaced_deployment.return_value = page(
        SimpleNamespace(metadata=metadata("redis-store")),
        SimpleNamespace(metadata=metadata("order-api")),
        SimpleNamespace(metadata=metadata("foreign", "monitoring")),
    )

    assert await ClusterReader(*kube).tool_targets() == ["order-api", "redis-store"]
    assert apps.list_namespaced_deployment.call_args.args == (NAMESPACE,)


async def test_rollout_uses_deployment_state_and_only_its_owned_replica_sets(kube):
    _, apps, _ = kube
    apps.read_namespaced_deployment.side_effect = None
    apps.read_namespaced_deployment.return_value = SimpleNamespace(
        metadata=metadata("order-api", uid="order-api", generation=4),
        spec=SimpleNamespace(replicas=3, template=SimpleNamespace(spec=pod().spec)),
        status=client.V1DeploymentStatus(
            observed_generation=4, updated_replicas=3, ready_replicas=2, available_replicas=2,
            conditions=[client.V1DeploymentCondition(
                type="Progressing", status="True", reason="NewReplicaSetAvailable",
                message="Do not return opaque controller condition messages",
            )],
        ),
    )

    def replica_set(name, revision, uid="order-api", namespace=NAMESPACE):
        ref = owner("order-api", "Deployment")
        ref.uid = uid
        return SimpleNamespace(
            metadata=metadata(name, namespace, uid="order-api-7db6" if revision == 4 else name, owner_references=[ref],
                              annotations={"deployment.kubernetes.io/revision": str(revision)}),
            spec=SimpleNamespace(replicas=1, template=SimpleNamespace(spec=pod().spec)),
            status=client.V1ReplicaSetStatus(replicas=1, ready_replicas=1),
        )

    apps.list_namespaced_replica_set.return_value = page(
        replica_set("order-api-first", 1),
        replica_set("order-api-current", 4),
        replica_set("order-api-old-uid", 8, uid="deleted-order-api"),
        replica_set("foreign", 9, namespace="monitoring"),
    )
    result = await ClusterReader(*kube).observe("order-api", "rollout")

    deployment = result.output["deployment"]
    assert deployment["name"] == "order-api"
    assert deployment["desiredReplicas"] == 3
    assert deployment["readyReplicas"] == 2
    assert deployment["generation"] == deployment["observedGeneration"] == 4
    assert deployment["containers"] == [{"name": "api", "image": "registry.example/order:2"}]
    assert deployment["conditions"] == [
        {"type": "Progressing", "status": "True", "reason": "NewReplicaSetAvailable"},
    ]
    assert [row["name"] for row in result.output["replicaSets"]] == ["order-api-current", "order-api-first"]
    assert result.resource_refs == ["order-api-7db6-xyz"]
    assert apps.read_namespaced_deployment.call_args.args == ("order-api", NAMESPACE)


async def test_endpoints_reads_one_service_and_its_endpoint_slices(kube):
    core, _, _ = kube
    service_name = "order-api"
    core.read_namespaced_service.return_value = client.V1Service(
        metadata=metadata(service_name, uid="current-service"),
        spec=client.V1ServiceSpec(type="ClusterIP", ports=[
            client.V1ServicePort(name="http", port=8080, target_port="http"),
        ]),
    )
    discovery = Mock()

    def endpoints(name, namespace=NAMESPACE, owner_uid=None):
        service_ref = owner(service_name, "Service") if owner_uid else None
        if service_ref:
            service_ref.uid = owner_uid
        return client.V1EndpointSlice(
            metadata=metadata(
                f"{name}-xyz", namespace, labels={"kubernetes.io/service-name": name},
                owner_references=[service_ref] if service_ref else None,
            ),
            address_type="IPv4",
            endpoints=[
                client.V1Endpoint(addresses=["10.42.0.9"], conditions=client.V1EndpointConditions(ready=True),
                                  target_ref=client.V1ObjectReference(kind="Pod", namespace=NAMESPACE, name="api-ready")),
                client.V1Endpoint(addresses=["10.42.0.10"], conditions=client.V1EndpointConditions(
                    ready=False, serving=True, terminating=True,
                ), target_ref=client.V1ObjectReference(kind="Pod", namespace="monitoring", name="foreign")),
            ],
        )

    discovery.list_namespaced_endpoint_slice.return_value = page(
        endpoints(service_name, owner_uid="current-service"),
        endpoints(service_name, owner_uid="deleted-service"),
        endpoints(service_name, namespace="monitoring"),
        endpoints("redis-store"),
    )
    result = await ClusterReader(*kube, discovery=discovery).observe(service_name, "endpoints")

    assert result.output["service"] == {
        "name": service_name, "namespace": NAMESPACE, "type": "ClusterIP",
        "ports": [{"name": "http", "protocol": "TCP", "port": 8080, "targetPort": "http"}],
    }
    assert result.output["endpointCount"] == 2
    assert result.output["readyCount"] == 1
    assert result.output["endpoints"][1]["terminating"] is True
    assert "podName" not in result.output["endpoints"][1]
    assert result.resource_refs == ["api-ready"]
    assert core.read_namespaced_service.call_args.args == (service_name, NAMESPACE)
    assert discovery.list_namespaced_endpoint_slice.call_args.args == (NAMESPACE,)
    assert discovery.list_namespaced_endpoint_slice.call_args.kwargs["label_selector"] == "kubernetes.io/service-name=order-api"


async def test_logs_are_bounded_and_return_separate_spill(kube):
    core, _, _ = kube
    core.list_namespaced_pod.return_value = page(pod(ready=True), pod("order-api-7db6-z"))
    response = core.read_namespaced_pod_log.return_value
    data = b"2026-11-24T01:20:00Z ERROR container restart\n" * 300
    data += b"x" * MAX_LOG_BYTES
    response.read.side_effect = lambda length: data[:length]

    report = await ClusterReader(*kube).observe("order-api", "logs")

    assert report.output == {
        "podName": "order-api-7db6-z", "container": "api", "lineCount": MAX_LOG_LINES,
        "byteLimitReached": True,
    }
    assert report.spill["namespace"] == NAMESPACE
    assert len(report.spill["lines"]) == MAX_LOG_LINES
    assert report.spill["lines"][0]["level"] == "ERROR"
    assert report.spill["lines"][0]["timestamp"] == "2026-11-24T01:20:00Z"
    assert len(report.spill["lines"][-1]["text"]) <= 2048
    assert "lines" not in report.output
    call = core.read_namespaced_pod_log.call_args
    assert call.args == ("order-api-7db6-z", NAMESPACE)
    assert call.kwargs["tail_lines"] == MAX_LOG_LINES
    assert call.kwargs["limit_bytes"] == MAX_LOG_BYTES
    assert call.kwargs["_preload_content"] is False
    response.read.assert_called_once_with(MAX_LOG_BYTES + 1)
    response.close.assert_called_once()
    response.release_conn.assert_called_once()


async def test_pod_log_read_does_not_fall_back_to_a_workload_with_same_name(kube):
    core, _, _ = kube
    core.read_namespaced_pod.return_value = pod("order-api")
    core.read_namespaced_pod_log.return_value.read.return_value = b"requested pod\n"
    reader = ClusterReader(*kube)

    result = await reader.pod_logs("order-api")

    assert result.resource_refs == ["order-api"]
    assert result.spill["lines"][0]["text"] == "requested pod"
    assert core.read_namespaced_pod_log.call_args.args == ("order-api", NAMESPACE)
    core.list_namespaced_pod.assert_not_called()
    core.read_namespaced_pod_log.reset_mock()

    core.read_namespaced_pod.side_effect = ApiException(status=404)
    with pytest.raises(ResourceNotFound):
        await reader.pod_logs("order-api")
    core.read_namespaced_pod_log.assert_not_called()


async def test_previous_pod_logs_handle_missing_terminated_container(kube):
    core, _, _ = kube
    core.read_namespaced_pod.return_value = pod("order-api-7db6-z")
    core.read_namespaced_pod_log.side_effect = [
        SimpleNamespace(read=lambda n: b"2026-11-26T00:00:00Z ERROR panic\n", close=lambda: None, release_conn=lambda: None),
        ApiException(status=400),
    ]
    reader = ClusterReader(*kube)

    prev = await reader.pod_logs("order-api-7db6-z", previous=True)
    assert prev.output["previous"] is True
    assert prev.spill["lines"][0]["text"] == "ERROR panic"
    assert prev.spill["lines"][0]["level"] == "ERROR"
    assert core.read_namespaced_pod_log.call_args.kwargs["previous"] is True

    missing = await reader.pod_logs("order-api-7db6-z", previous=True)
    assert missing.output["unavailable"] == "previous_not_found"
    assert missing.spill["lines"] == []


async def test_metrics_have_fixed_window_and_never_fill_missing_series(kube):
    requests = []
    omit_error_samples = False

    def prometheus(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        params = request.url.params
        timestamp = float(params["start"])
        omit_series = omit_error_samples and "http_requests_total" in params["query"]
        result = [] if omit_series else [{"metric": {}, "values": [[timestamp, "3.25"], [timestamp + 30, "NaN"]]}]
        return httpx.Response(
            200, json={"status": "success", "data": {"resultType": "matrix", "result": result}},
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(prometheus)) as prom_client:
        reader = ClusterReader(*kube, prometheus_url="http://prometheus.monitoring", prometheus_client=prom_client)
        report = await reader.observe("order-api", "metrics")
        assert report.metrics_profile["cpuSeries"] == [3.25]
        assert report.metrics_profile["limitMi"] == 256

        omit_error_samples = True
        partial = await reader.observe("order-api", "metrics")
        assert partial.metrics_profile is not None
        assert partial.metrics_profile["cpuSeries"] == [3.25]
        assert partial.metrics_profile["memorySeries"] == [3.25]
        assert partial.metrics_profile["errorSeries"] == []
        assert partial.metrics_profile["errorAvailable"] is False
        assert not partial.output["errorPercent"]
        assert partial.output["memoryMi"][0]["value"] == 3.25

    assert len(requests) == 6
    for request in requests:
        query = request.url.params
        assert request.url.path == "/api/v1/query_range"
        assert 'namespace="demo-app",pod=~"order-api-7db6-xyz"' in query["query"]
        assert float(query["end"]) - float(query["start"]) == 600
        assert query["step"] == "30"


@pytest.mark.parametrize("code, payload", [
    (503, {"status": "error"}),
    (200, {"status": "success", "data": {"resultType": "matrix", "result": ["invalid"]}}),
])
async def test_metrics_normalizes_upstream_errors_for_the_tool_runner(kube, code, payload):
    transport = httpx.MockTransport(lambda request: httpx.Response(code, json=payload))
    async with httpx.AsyncClient(transport=transport) as prom_client:
        reader = ClusterReader(*kube, prometheus_url="http://prometheus.monitoring", prometheus_client=prom_client)
        with pytest.raises(ClusterUnavailable, match="Prometheus observation unavailable"):
            await reader.observe("order-api", "metrics")


def test_kubeconfig_exec_auth_is_rejected_before_loading(tmp_path):
    path = tmp_path / "config.yaml"
    path.write_text("""
apiVersion: v1
kind: Config
clusters:
- name: test
  cluster:
    server: https://127.0.0.1:6443
contexts:
- name: local
  context:
    cluster: test
    user: example
current-context: local
users:
- name: example
  user:
    exec:
      command: should-not-run
""", encoding="utf-8")

    with pytest.raises(ValueError, match="static"):
        create_cluster(Settings(
            cluster_mode="kubeconfig", kubeconfig_path=str(path), kubeconfig_context="local",
        ))


async def test_endpoints_handles_empty_endpoint_slices_with_none_endpoints(kube):
    core, _, _ = kube
    service_name = "redis-store"
    core.read_namespaced_service.return_value = client.V1Service(
        metadata=metadata(service_name, uid="redis-service"),
        spec=client.V1ServiceSpec(type="ClusterIP", ports=[
            client.V1ServicePort(name="redis", port=6379, target_port=6379),
        ]),
    )
    discovery = Mock()
    discovery.list_namespaced_endpoint_slice.return_value = page(
        client.V1EndpointSlice(
            metadata=metadata("redis-store-empty", labels={"kubernetes.io/service-name": service_name}),
            address_type="IPv4",
            endpoints=None,
        ),
        SimpleNamespace(
            metadata=metadata("redis-store-noaddr", labels={"kubernetes.io/service-name": service_name}),
            address_type="IPv4",
            endpoints=[SimpleNamespace(addresses=None, conditions=None, target_ref=None)],
        ),
    )

    result = await ClusterReader(*kube, discovery=discovery).observe(service_name, "endpoints")

    assert result.output["endpointCount"] == 1
    assert result.output["readyCount"] == 0
    assert result.output["endpoints"] == [{
        "addressType": "IPv4",
        "addresses": [],
        "ready": None,
        "serving": None,
        "terminating": None,
    }]
    assert result.resource_refs == []


async def test_readiness_projects_oom_termination_and_memory_resources(kube):
    core, _, _ = kube
    oom_pod = client.V1Pod(
        metadata=metadata("order-api-7db6-oom", owner_references=[owner("order-api-7db6", "ReplicaSet")]),
        spec=client.V1PodSpec(
            containers=[
                client.V1Container(
                    name="order-api",
                    image="docker.io/library/python:3.12-slim",
                    resources=client.V1ResourceRequirements(
                        requests={"memory": "12Mi"},
                        limits={"memory": "12Mi"},
                    ),
                ),
            ],
            node_name="podpond-local",
        ),
        status=client.V1PodStatus(
            phase="Running",
            container_statuses=[
                client.V1ContainerStatus(
                    name="order-api",
                    ready=False,
                    restart_count=2,
                    image="docker.io/library/python:3.12-slim",
                    image_id="sha256:oom",
                    state=client.V1ContainerState(
                        waiting=client.V1ContainerStateWaiting(reason="CrashLoopBackOff"),
                    ),
                    last_state=client.V1ContainerState(
                        terminated=client.V1ContainerStateTerminated(reason="OOMKilled", exit_code=137),
                    ),
                ),
            ],
        ),
    )
    core.list_namespaced_pod.return_value = page(oom_pod)

    reader = ClusterReader(*kube)
    snap = await reader.snapshot()
    assert "lastTerminatedReason" not in snap.pods[0]
    assert "memoryLimit" not in snap.pods[0]

    readiness = await reader.observe("order-api", "readiness")
    assert len(readiness.output["pods"]) == 1
    row = readiness.output["pods"][0]
    assert row["status"] == "CrashLoopBackOff"
    assert row["lastTerminatedReason"] == "OOMKilled"
    assert row["lastExitCode"] == 137
    assert row["memoryLimit"] == "12Mi"
    assert row["memoryRequest"] == "12Mi"
