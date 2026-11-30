import argparse
import json
from importlib.util import module_from_spec, spec_from_file_location
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import threading

import pytest

spec = spec_from_file_location("chaos_bench", Path(__file__).resolve().parents[1] / "chaos_bench.py")
chaos_bench = module_from_spec(spec)
assert spec and spec.loader
spec.loader.exec_module(chaos_bench)
BenchError = chaos_bench.BenchError
burst_load = chaos_bench.burst_load
checked_url = chaos_bench.checked_url
noise_storm = chaos_bench.noise_storm
oom_manifest = chaos_bench.oom_manifest
redis_outage = chaos_bench.redis_outage
scale_patch = chaos_bench.scale_patch


def test_context_validation_requests_json_and_accepts_k3s(monkeypatch):
    calls = []

    def kubectl(args, *parts, **kwargs):
        calls.append(parts)
        if parts[:1] == ("version",):
            return json.dumps({"serverVersion": {"gitVersion": "v1.31.4+k3s1"}})
        if "-o" not in parts:
            return "apiVersion: v1\nkind: Namespace\nmetadata:\n  name: demo-app\n"
        return json.dumps({"metadata": {"name": "demo-app"}})

    monkeypatch.setattr(chaos_bench, "command", kubectl)
    identity = chaos_bench.validate_context(argparse.Namespace(context="podpond-demo"))

    assert identity == {"context": "podpond-demo", "serverVersion": "v1.31.4+k3s1",
                        "namespace": "demo-app"}
    assert calls == [("version", "-o", "json"), ("get", "namespace", "demo-app", "-o", "json")]


def test_context_validation_rejects_non_k3s_before_namespace_lookup(monkeypatch):
    calls = []

    def kubectl(args, *parts, **kwargs):
        calls.append(parts)
        return json.dumps({"serverVersion": {"gitVersion": "v1.31.4"}})

    monkeypatch.setattr(chaos_bench, "command", kubectl)
    with pytest.raises(BenchError, match="did not report a K3s version"):
        chaos_bench.validate_context(argparse.Namespace(context="other-cluster"))

    assert calls == [("version", "-o", "json")]


def test_redis_patch_is_target_uid_and_version_bound():
    scale = {"metadata": {"namespace": "demo-app", "name": "redis-store",
                           "uid": "redis-uid", "resourceVersion": "42"}, "spec": {"replicas": 1}}
    assert scale_patch(scale, 0) == [
        {"op": "test", "path": "/metadata/uid", "value": "redis-uid"},
        {"op": "test", "path": "/metadata/resourceVersion", "value": "42"},
        {"op": "replace", "path": "/spec/replicas", "value": 0},
    ]
    with pytest.raises(BenchError):
        scale_patch(scale, 3)


def test_redis_preview_does_not_mutate_without_both_explicit_acknowledgements(monkeypatch, capsys):
    args = argparse.Namespace(duration=45, execute=True, confirm=False)
    monkeypatch.setattr(chaos_bench, "validate_context", lambda _: {"context": "selected-lab"})
    monkeypatch.setattr(chaos_bench, "redis_plan", lambda _: (
        {"metadata": {"uid": "redis-uid"}},
        {"metadata": {"uid": "redis-uid", "resourceVersion": "42"}, "spec": {"replicas": 1}},
    ))
    writes = []
    monkeypatch.setattr(chaos_bench, "command", lambda *args, **kwargs: writes.append(args))
    with pytest.raises(BenchError, match="--confirm-redis-outage"):
        redis_outage(args)
    assert len(writes) == 1 and "--dry-run=server" in writes[0]
    assert json.loads(capsys.readouterr().out)["namespace"] == "demo-app"


def test_oom_pod_is_scoped_limited_and_expires():
    resource = oom_manifest("podpond-chaos-oom-test", 300)
    assert resource["metadata"]["namespace"] == "demo-app"
    assert resource["spec"]["backoffLimit"] == 0
    assert resource["spec"]["activeDeadlineSeconds"] == 120
    assert resource["spec"]["ttlSecondsAfterFinished"] == 300
    pod = resource["spec"]["template"]["spec"]
    assert pod["automountServiceAccountToken"] is False
    assert pod["containers"][0]["resources"]["limits"]["memory"] == "32Mi"


@pytest.mark.parametrize("value", [
    "http://192.0.2.1/api", "https://operator:secret@example.test", "https://example.test/?token=x",
])
def test_target_url_rejects_credentials_or_cleartext(value):
    with pytest.raises(BenchError):
        checked_url(value, allow_http=True)


def test_burst_load_sends_only_the_requested_number_of_bounded_gets():
    class Handler(BaseHTTPRequestHandler):
        requests = 0

        def do_GET(self):
            Handler.requests += 1
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b"ok")

        def log_message(self, *_):
            return

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        burst_load(argparse.Namespace(target_url=f"http://127.0.0.1:{server.server_port}/health",
                                      requests=13, workers=4, duration=10, timeout=1, execute=True))
        assert Handler.requests == 13
    finally:
        server.shutdown()
        server.server_close()


def test_noise_storm_preview_does_not_send_alerts(monkeypatch, capsys):
    args = argparse.Namespace(alertmanager_url="https://alerts.example.test", count=9, duration=60, execute=False)
    monkeypatch.setattr(chaos_bench, "build_opener", lambda *_: pytest.fail("preview must not send requests"))
    noise_storm(args)
    result = json.loads(capsys.readouterr().out)
    assert result["count"] == 9
    assert result["namespace"] == "monitoring"


def test_noise_storm_rejects_more_than_one_podpond_webhook_batch(monkeypatch, capsys):
    monkeypatch.setattr(chaos_bench, "build_opener", lambda *_: pytest.fail("preview must not send requests"))
    command = ["noise-storm", "--alertmanager-url", "https://alerts.example.test", "--count"]

    assert chaos_bench.main([*command, "256"]) == 0
    assert json.loads(capsys.readouterr().out)["count"] == 256
    with pytest.raises(BenchError, match="256 alerts"):
        chaos_bench.main([*command, "257"])
