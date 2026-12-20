import argparse
import base64
from contextlib import nullcontext
from datetime import datetime, timedelta, timezone
from pathlib import Path
from subprocess import CompletedProcess
from types import SimpleNamespace

import pytest

from deploy import preflight


@pytest.mark.parametrize("url", ["http://podpond.example.internal", "https://user:token@podpond.example.internal",
                                  "https://podpond.example.internal?token=example", "https://podpond.example.internal/a"])
def test_rejects_gateway_urls_with_cleartext_credentials_or_unexpected_base(url):
    with pytest.raises(argparse.ArgumentTypeError):
        preflight.Gateway.from_url(url)


def test_assigns_only_the_https_host_and_port_to_valid_gateway():
    assert preflight.Gateway.from_url("https://podpond.example.internal:18443/api/v1/") == preflight.Gateway(
        "podpond.example.internal", 18443,
    )


def test_delegated_permissions_use_service_account_groups_and_treat_review_failure_as_unknown(monkeypatch):
    cluster = preflight.Cluster(Path("fixture.kubeconfig"), "fixture")

    def denied(*args):
        assert args[:5] == ("-n", "demo-app", "auth", "can-i", "patch")
        assert "system:serviceaccounts:podpond-system" in args
        assert "system:authenticated" in args
        assert args[-2:] == ("--subresource", "scale")
        return CompletedProcess(args, 1, stdout="no\n", stderr="")

    monkeypatch.setattr(cluster, "run", denied)
    cluster.permission("podpond-observer", "demo-app", "patch", "deployments.apps/order-api", False, subresource="scale")
    with pytest.raises(preflight.CheckFailed, match="was no"):
        cluster.permission("podpond-observer", "demo-app", "patch", "deployments.apps/order-api", True, subresource="scale")

    monkeypatch.setattr(cluster, "run", lambda *args: CompletedProcess(args, 1, stdout="", stderr="sensitive error details"))
    with pytest.raises(preflight.CheckFailed, match="permission review failed") as error:
        cluster.permission("podpond-observer", "demo-app", "patch", "deployments.apps/order-api", False)
    assert "sensitive" not in str(error.value)


def test_pod_identity_checks_account_name_and_live_token_projection():
    projected = [{"projected": {"sources": [{"serviceAccountToken": {"path": "token"}}]}}]
    with pytest.raises(preflight.CheckFailed, match="token is not projected"):
        preflight.verify_pod_identity({"serviceAccountName": "podpond-observer"}, "podpond-observer", live=True)
    with pytest.raises(preflight.CheckFailed, match="token volume is projected"):
        preflight.verify_pod_identity({"automountServiceAccountToken": False, "volumes": projected}, None)
    preflight.verify_pod_identity({"serviceAccountName": "podpond-observer", "volumes": projected}, "podpond-observer", live=True)


def test_leaves_tls_trust_configuration_while_disabling_proxy_variables(monkeypatch):
    monkeypatch.setenv("HTTPS_PROXY", "http://example.internal:9000")
    monkeypatch.setenv("http_proxy", "http://example.internal:9000")
    monkeypatch.setenv("SSL_CERT_FILE", "fixture.pem")
    monkeypatch.setenv(preflight.TOKEN_ENV, "fake-secret")
    env = preflight.without_proxies()
    assert "https_proxy" not in {key.lower() for key in env}
    assert "http_proxy" not in {key.lower() for key in env}
    assert env["SSL_CERT_FILE"] == "fixture.pem"
    assert preflight.TOKEN_ENV.lower() not in {key.lower() for key in env}


def test_worker_completion_probe_has_a_valid_shape_but_an_unclaimed_lease():
    path = "/internal/worker/complete"
    (_, method, _, payload) = next(route for route in preflight.ROUTES if route[2] == path)
    assert method == "POST"
    assert payload["leaseToken"] == "0" * 32
    assert [event["kind"] for event in payload["trace"]] == ["tool_call", "observation", "summary"]
    assert payload["trace"][1]["output"] == {}


def test_worker_team_progress_is_routed_through_the_private_gateway():
    path = "/internal/worker/progress"
    (_, method, _, payload) = next(route for route in preflight.ROUTES if route[2] == path)
    assert method == "POST"
    assert payload == {
        "taskId": "preflight-unleased", "leaseToken": "0" * 32,
        "role": "diagnostician", "status": "running",
    }
    route_manifest = Path(__file__).resolve().parents[1] / "deploy/traefik-private.example.yaml"
    manifest_text = route_manifest.read_text(encoding="utf-8")
    assert "Path(`/api/v1/internal/worker/progress`)" in manifest_text
    for expected_owner, expected_method, expected_path in (
        ("worker", "POST", "/internal/worker/mcp/call"),
        ("operator", "GET", "/benchmark/live"),
        ("operator", "GET", "/policy/authorization"),
        ("operator", "GET", "/notifications/webhook"),
    ):
        matched = next(route for route in preflight.ROUTES if route[2] == expected_path)
        assert matched[0] == expected_owner
        assert matched[1] == expected_method
        assert f"Path(`/api/v1{expected_path}`)" in manifest_text


def test_tool_inventory_and_endpoint_permissions_remain_read_only_in_demo_app():
    assert {
        (preflight.OBSERVER, preflight.DEMO, "list", "deployments.apps", True, None),
        (preflight.OBSERVER, preflight.DEMO, "get", "services/order-api", True, None),
        (preflight.OBSERVER, preflight.DEMO, "list", "endpointslices.discovery.k8s.io", True, None),
        (preflight.OBSERVER, preflight.DEMO, "patch", "endpointslices.discovery.k8s.io", False, None),
        (preflight.OBSERVER, preflight.SYSTEM, "list", "deployments.apps", False, None),
        (preflight.OBSERVER, preflight.SYSTEM, "get", "services/podpond-api", False, None),
        (preflight.OBSERVER, preflight.SYSTEM, "list", "endpointslices.discovery.k8s.io", False, None),
    }.issubset(preflight.PERMISSIONS)


def test_desktop_relay_requires_authentication_and_is_operator_only(monkeypatch):
    gateways = {name: preflight.Gateway(f"{name}.example.internal", 443) for name in preflight.AUDIENCES}
    args = argparse.Namespace(kubeconfig=Path("fixture.kubeconfig"), context="fixture", ca_bundle=None,
                              external_postgres=True, external_redis=True, connect_to={},
                              **{f"{name}_url": gateway for name, gateway in gateways.items()})
    monkeypatch.delenv(preflight.TOKEN_ENV, raising=False)
    cluster = SimpleNamespace(resource=lambda *args: None, permission=lambda *args, **kwargs: None)
    monkeypatch.setattr(preflight, "Cluster", lambda *args: cluster)
    for check in ("check_server", "verify_order_api", "demo_deployment", "verify_deployment", "verify_api_ready"):
        monkeypatch.setattr(preflight, check, lambda *args: None)

    probes = {}

    def https_request(gateway, context, address, method, path, expected, *, payload=None, upgrade=False):
        if path.startswith("/relay/session"):
            assert payload is None
            probes[gateway.host, path] = (method, expected, upgrade)

    monkeypatch.setattr(preflight, "https_request", https_request)
    assert preflight.preflight(args) == 0
    assert probes == {
        ("operator.example.internal", "/relay/session-ticket"): ("POST", 401, False),
        ("alerts.example.internal", "/relay/session-ticket"): ("POST", 404, False),
        ("worker.example.internal", "/relay/session-ticket"): ("POST", 404, False),
        ("operator.example.internal", "/relay/session"): ("GET", 403, True),
        ("alerts.example.internal", "/relay/session"): ("GET", 404, True),
        ("worker.example.internal", "/relay/session"): ("GET", 404, True),
    }


def test_relay_upgrade_probe_sends_no_credentials_or_subprotocol(monkeypatch):
    def request(method, path, body, headers):
        assert (method, path, body) == ("GET", "/api/v1/relay/session", None)
        websocket_key = headers.pop("Sec-WebSocket-Key")
        assert len(base64.b64decode(websocket_key, validate=True)) == 16
        assert headers == {"Connection": "Upgrade", "Upgrade": "websocket", "Sec-WebSocket-Version": "13"}

    connection = SimpleNamespace(request=request, getresponse=lambda: nullcontext(SimpleNamespace(status=403)),
                                 close=lambda: None)
    monkeypatch.setattr(preflight, "DirectHTTPS", lambda *args: connection)
    gateway = preflight.Gateway("operator.example.internal", 443)
    preflight.https_request(gateway, None, None, "GET", "/relay/session", 403, upgrade=True)


def test_heartbeat_requires_distinct_recent_norma_workers(monkeypatch):
    current = datetime.now(timezone.utc)
    recent = {"worker": "Norma-" + "a" * 16, "status": "IDLE", "time": current.isoformat()}
    records = [recent, recent, {**recent, "worker": "Observer-test"},
               {**recent, "worker": "Norma-" + "b" * 16, "time": (current - timedelta(seconds=60)).isoformat()}]
    gateway = preflight.Gateway("podpond.example.internal", 443)

    def snapshot(target, context, connect_to, method, path, expected, *, token):
        assert (target, method, path, expected) == (gateway, "GET", "/console/snapshot", 200)
        assert token == "fake-token"
        return {"watchdogLogs": records}

    monkeypatch.setattr(preflight, "https_request", snapshot)
    preflight.verify_worker_heartbeats(gateway, None, None, "fake-token", 1)
    with pytest.raises(preflight.CheckFailed, match="expected 2 Norma identities, observed 1"):
        preflight.verify_worker_heartbeats(gateway, None, None, "fake-token", 2)


def test_order_api_requires_owned_history_and_memory_limit():
    class Cluster:
        def resource(self, kind, name, namespace):
            assert (kind, name, namespace) == ("deployment", "order-api", "demo-app")
            return workload

        def read_json(self, *args):
            assert args == ("-n", "demo-app", "get", "rs", "-o", "json")
            return {"items": history}

    def deployment_revision(number, image, owner="deployment"):
        return {
            "metadata": {"uid": "deployment", "annotations": {preflight.REVISION: str(number)},
                         "ownerReferences": [{"uid": owner, "controller": True}]},
            "spec": {"template": {"spec": {"containers": [
                {"name": "order-api", "image": image, "resources": {"limits": {"memory": "512Mi"}}},
            ]}}},
        }

    workload = deployment_revision(3, "example/order:latest")
    history = [deployment_revision(3, "example/order:latest"), deployment_revision(2, "example/order:prior", "other")]
    with pytest.raises(preflight.CheckFailed, match="no unique owned ReplicaSet"):
        preflight.verify_order_api(Cluster())
    history.append(deployment_revision(2, "example/order:prior"))
    preflight.verify_order_api(Cluster())
    preflight.order_container(workload)["resources"]["limits"].clear()
    with pytest.raises(preflight.CheckFailed, match="no explicit memory limit"):
        preflight.verify_order_api(Cluster())
