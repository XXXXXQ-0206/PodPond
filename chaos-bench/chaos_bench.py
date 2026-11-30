"""Standalone, bounded Chaos Bench for an explicitly selected demo-app cluster."""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
import json
import math
import os
import subprocess
import sys
import threading
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener
from uuid import uuid4


NAMESPACE = "demo-app"
REDIS_DEPLOYMENT = "redis-store"
OOM_IMAGE = "docker.io/library/busybox:1.36.1"
OOM_MEMORY = "32Mi"
OOM_SECONDS = 120
RESTORE_TIMEOUT = 20
MAX_NOISE_ALERTS = 256


class BenchError(Exception):
    pass


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, request, response, code, message, headers, new_url):
        return None


def checked_url(value: str, *, allow_http: bool) -> str:
    try:
        address = urlsplit(value)
        loopback = address.hostname in {"127.0.0.1", "::1", "localhost"}
        if (address.scheme not in ({"https"} | ({"http"} if allow_http else set()))
                or not address.hostname or address.username or address.password
                or address.query or address.fragment or (address.scheme == "http" and not loopback)):
            raise ValueError
        return value.rstrip("/")
    except (TypeError, ValueError):
        raise BenchError("目标地址必须使用 HTTPS。HTTP 仅允许本机回环地址。") from None


def command(args: argparse.Namespace, *parts: str, input_text: str | None = None,
            timeout: int = 20) -> str:
    invocation = ["kubectl"]
    if args.kubeconfig:
        invocation.extend(["--kubeconfig", args.kubeconfig])
    invocation.extend(["--context", args.context, *parts])
    try:
        result = subprocess.run(
            invocation, input=input_text, text=True, capture_output=True,
            timeout=timeout, check=False,
            env={key: value for key, value in os.environ.items()
                 if key.lower() not in {"http_proxy", "https_proxy", "all_proxy", "no_proxy"}},
        )
    except (FileNotFoundError, subprocess.TimeoutExpired, OSError):
        raise BenchError("kubectl is unavailable or timed out") from None
    if result.returncode:
        # Do not print raw stderr. Authentication helpers can include sensitive context in errors.
        raise BenchError(f"kubectl rejected the requested demo-app operation (exit {result.returncode})")
    return result.stdout


def read_json(args: argparse.Namespace, *parts: str) -> dict:
    try:
        return json.loads(command(args, *parts))
    except (json.JSONDecodeError, TypeError):
        raise BenchError("Kubernetes returned an invalid resource") from None


def validate_context(args: argparse.Namespace) -> dict:
    server = read_json(args, "version", "-o", "json").get("serverVersion", {})
    git_version = server.get("gitVersion", "")
    if "+k3s" not in git_version:
        raise BenchError("The selected Kubernetes API did not report a K3s version")
    namespace = read_json(args, "get", "namespace", NAMESPACE, "-o", "json")
    if namespace.get("metadata", {}).get("name") != NAMESPACE:
        raise BenchError("The selected cluster does not contain demo-app")
    return {"context": args.context, "serverVersion": git_version, "namespace": NAMESPACE}


def redis_plan(args: argparse.Namespace) -> tuple[dict, dict]:
    before = read_json(args, "-n", NAMESPACE, "get", "deployment", REDIS_DEPLOYMENT, "-o", "json")
    meta, spec = before.get("metadata", {}), before.get("spec", {})
    replicas = spec.get("replicas", 1)
    if (meta.get("namespace"), meta.get("name")) != (NAMESPACE, REDIS_DEPLOYMENT):
        raise BenchError("The Kubernetes response does not match the allowed Redis target")
    if not meta.get("uid") or not meta.get("resourceVersion") or type(replicas) is not int or replicas != 1:
        raise BenchError("Redis recovery simulation requires the single redis-store demo replica")
    scale = read_json(args, "-n", NAMESPACE, "get", "deployment", REDIS_DEPLOYMENT,
                      "--subresource=scale", "-o", "json")
    scale_meta = scale.get("metadata", {})
    if (scale_meta.get("uid") != meta["uid"] or scale_meta.get("resourceVersion") != meta["resourceVersion"]
            or scale.get("spec", {}).get("replicas", 0) != replicas):
        raise BenchError("redis-store changed while the bounded fault was being prepared")
    return before, scale


def scale_patch(scale: dict, desired: int) -> list[dict]:
    metadata = scale["metadata"]
    spec = scale.get("spec", {})
    if type(desired) is not int or desired not in {0, 1}:
        raise BenchError("The Redis scenario supports only demo-app/redis-store 1 -> 0 -> 1")
    return [
        {"op": "test", "path": "/metadata/uid", "value": metadata["uid"]},
        {"op": "test", "path": "/metadata/resourceVersion", "value": metadata["resourceVersion"]},
        {"op": "replace" if "replicas" in spec else "add", "path": "/spec/replicas", "value": desired},
    ]


def apply_scale(args: argparse.Namespace, scale: dict, desired: int) -> None:
    patch = json.dumps(scale_patch(scale, desired), separators=(",", ":"))
    command(args, "-n", NAMESPACE, "patch", "deployment", REDIS_DEPLOYMENT, "--subresource=scale",
            "--type=json", "--patch", patch)


def redis_outage(args: argparse.Namespace) -> None:
    identity = validate_context(args)
    before, scale = redis_plan(args)
    print(json.dumps({"context": identity["context"], "namespace": NAMESPACE,
                      "target": REDIS_DEPLOYMENT, "fromReplicas": 1,
                      "temporaryReplicas": 0, "restoreReplicas": 1,
                      "durationSeconds": args.duration}, ensure_ascii=False))
    # Confirm the exact resource version will still pass the admission server before changing it.
    create_patch = scale_patch(scale, 0)
    command(args, "-n", NAMESPACE, "patch", "deployment", REDIS_DEPLOYMENT, "--subresource=scale",
            "--type=json", "--dry-run=server", "--patch",
            json.dumps(create_patch, separators=(",", ":")))
    if not args.execute:
        return
    if not args.confirm:
        raise BenchError("Redis outage execution requires both --execute and --confirm-redis-outage")
    attempted = False
    try:
        attempted = True
        apply_scale(args, scale, 0)
        print("redis-store reduced to zero replicas. Restoring the previously observed single replica.", flush=True)
        time.sleep(args.duration)
    except KeyboardInterrupt:
        print("Restoring redis-store after interruption.", file=sys.stderr, flush=True)
    finally:
        if attempted:
            current = read_json(args, "-n", NAMESPACE, "get", "deployment", REDIS_DEPLOYMENT,
                                "--subresource=scale", "-o", "json")
            current_meta = current.get("metadata", {})
            if current_meta.get("uid") != before["metadata"]["uid"]:
                raise BenchError("redis-store was replaced during the fault. Manual recovery is required.")
            current_replicas = current.get("spec", {}).get("replicas", 0)
            if current_replicas == 1:
                print("redis-store still has one replica. No restore was required.", flush=True)
            elif current_replicas != 0:
                raise BenchError("redis-store changed during the fault. Its current setting was preserved.")
            else:
                apply_scale(args, current, 1)
                print("redis-store restored to its previous replica count.", flush=True)


def oom_manifest(job_name: str, ttl: int) -> dict:
    return {
        "apiVersion": "batch/v1", "kind": "Job",
        "metadata": {"name": job_name, "namespace": NAMESPACE,
                     "labels": {"app.kubernetes.io/managed-by": "chaos-bench",
                                "podpond.io/fault": "oom-leak", "podpond.io/target": "order-api"}},
        "spec": {"backoffLimit": 0, "activeDeadlineSeconds": OOM_SECONDS,
                 "ttlSecondsAfterFinished": ttl,
                 "template": {
                     "metadata": {"labels": {"app": "podpond-chaos-oom", "podpond.io/target": "order-api"}},
                     "spec": {"restartPolicy": "Never", "automountServiceAccountToken": False,
                              "terminationGracePeriodSeconds": 0,
                              "securityContext": {"runAsNonRoot": True, "runAsUser": 65532,
                                                  "runAsGroup": 65532, "seccompProfile": {"type": "RuntimeDefault"}},
                              "containers": [{
                                  "name": "controlled-oom", "image": OOM_IMAGE,
                                  "imagePullPolicy": "IfNotPresent",
                                  "command": ["/bin/sh", "-c",
                                              "exec awk 'BEGIN { while (1) { data[NR]=sprintf(\"%0128d\",NR); NR++ } }'"],
                                  "resources": {"requests": {"cpu": "25m", "memory": "16Mi"},
                                                "limits": {"cpu": "500m", "memory": "32Mi"}},
                              }],
                     },
                 },
                 },
    }


def oom_leak(args: argparse.Namespace) -> None:
    identity = validate_context(args)
    job_name = "podpond-chaos-oom-" + uuid4().hex[:10]
    manifest = oom_manifest(job_name, args.ttl)
    document = json.dumps(manifest, separators=(",", ":"))
    print(json.dumps({"context": identity["context"], "namespace": NAMESPACE, "job": job_name,
                      "reason": "bounded temporary 32Mi OOM fixture", "ttlAfterCompletion": args.ttl},
                     ensure_ascii=False))
    command(args, "create", "--dry-run=server", "-f", "-", input_text=document)
    if not args.execute:
        return
    if not args.confirm:
        raise BenchError("OOM scenario requires both --execute and --confirm-demo-oom")
    command(args, "create", "-f", "-", input_text=document)
    print(f"Created {NAMESPACE}/{job_name}. TTL cleanup is set to {args.ttl}s after completion.", flush=True)
    try:
        command(args, "-n", NAMESPACE, "wait", f"--for=condition=Failed", f"job/{job_name}",
                f"--timeout={OOM_SECONDS + 5}s", timeout=OOM_SECONDS + 10)
    except BenchError as exc:
        print(f"Job monitoring ended. TTL remains active. {exc}", file=sys.stderr)
        raise
    status = read_json(args, "-n", NAMESPACE, "get", "job", job_name, "-o", "json").get("status", {})
    failed = status.get("failed", 0)
    if failed != 1:
        raise BenchError("The bounded OOM fixture did not record exactly one failed Pod")
    print(f"{job_name} completed under the 32Mi memory limit. The completed Job will expire automatically.")


def load_target(value: str) -> str:
    return checked_url(value, allow_http=True)


def single_request(opener, url: str, timeout: float) -> tuple[int | None, float]:
    started = time.monotonic()
    try:
        with opener.open(Request(url, method="GET", headers={"User-Agent": "PodPond-Chaos-Bench/1"}),
                         timeout=timeout) as response:
            response.read(1)
            return response.status, time.monotonic() - started
    except HTTPError as error:
        return error.code, time.monotonic() - started
    except (URLError, OSError, TimeoutError):
        return None, time.monotonic() - started


def burst_load(args: argparse.Namespace) -> None:
    target = load_target(args.target_url)
    print(json.dumps({"target": target, "method": "GET", "requests": args.requests,
                      "workers": args.workers, "durationSeconds": args.duration}, ensure_ascii=False))
    if not args.execute:
        return
    opener = build_opener(ProxyHandler({}), NoRedirect())
    start = time.monotonic()
    latencies: list[float] = []
    statuses: dict[str, int] = {}
    lock = threading.Lock()
    deadline = start + args.duration
    worker_counts = [args.requests // args.workers + (index < args.requests % args.workers)
                     for index in range(args.workers)]

    def run_one(count: int) -> None:
        for _ in range(count):
            if time.monotonic() >= deadline:
                return
            code, elapsed = single_request(opener, target, args.timeout)
            with lock:
                label = str(code) if code is not None else "network_error"
                statuses[label] = statuses.get(label, 0) + 1
                latencies.append(elapsed)

    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        list(pool.map(run_one, worker_counts))
    latencies.sort()
    if not latencies:
        raise BenchError("The bounded load run produced no requests")
    percentile = latencies[max(0, math.ceil(0.95 * len(latencies)) - 1)]
    print(json.dumps({"target": target, "requests": len(latencies), "responses": statuses,
                      "elapsedSeconds": round(time.monotonic() - start, 3),
                      "p95Milliseconds": round(percentile * 1000, 2)}, ensure_ascii=False))


def noise_storm(args: argparse.Namespace) -> None:
    target = checked_url(args.alertmanager_url, allow_http=True)
    labels = [{"alertname": "ChaosBenchNoise", "namespace": "monitoring", "severity": "warning",
               "podpond.io/source": f"chaos-bench-{uuid4().hex}"} for _ in range(args.count)]
    print(json.dumps({"target": target + "/api/v2/alerts", "count": args.count,
                      "namespace": "monitoring", "purpose": "Fast Path noise filtering"}, ensure_ascii=False))
    if not args.execute:
        return
    opener = build_opener(ProxyHandler({}), NoRedirect())
    now = datetime.now(UTC)
    alerts = [{"labels": label, "startsAt": now.isoformat(timespec="seconds"),
               "endsAt": (now + timedelta(seconds=args.duration)).isoformat(timespec="seconds"),
               "annotations": {"summary": "Bounded Chaos Bench noise-filter validation"}}
              for label in labels]
    payload = json.dumps(alerts, separators=(",", ":")).encode("utf-8")
    request = Request(target + "/api/v2/alerts", data=payload,
                      headers={"Content-Type": "application/json", "User-Agent": "PodPond-Chaos-Bench/1"},
                      method="POST")
    try:
        with opener.open(request, timeout=8) as response:
            if response.status not in {200, 202}:
                raise BenchError("Alertmanager did not accept the bounded noise batch")
            response.read(1024)
    except HTTPError as error:
        raise BenchError(f"Alertmanager rejected the noise batch (HTTP {error.code})") from None
    except (URLError, OSError, TimeoutError):
        raise BenchError("The Alertmanager noise request failed") from None
    print(f"Sent {len(alerts)} synthetic monitoring alerts to Alertmanager.")


def parser() -> argparse.ArgumentParser:
    root = argparse.ArgumentParser(prog="chaos-bench")
    commands = root.add_subparsers(dest="scenario", required=True)

    for name, description in (("oom-leak", "Create a bounded OOM Pod fixture in demo-app."),
                              ("redis-outage", "Temporarily scale only demo-app/redis-store to zero.")):
        item = commands.add_parser(name, help=description)
        item.add_argument("--kubeconfig", help="Explicit kubeconfig file")
        item.add_argument("--context", required=True, help="Explicit Kubernetes context")
        item.add_argument("--execute", action="store_true", help="Perform the listed bounded fault")
        if name == "oom-leak":
            item.add_argument("--ttl", type=int, default=300, help="Seconds to retain completed OOM records")
            item.add_argument("--confirm-demo-oom", dest="confirm", action="store_true",
                              help="Acknowledge one isolated demo-app OOM fixture")
        else:
            item.add_argument("--duration", type=int, default=45, help="Seconds before restoring one replica")
            item.add_argument("--confirm-redis-outage", dest="confirm", action="store_true",
                              help="Acknowledge the temporary demo-app/redis-store outage")
        item.set_defaults(handler=oom_leak if name == "oom-leak" else redis_outage)

    load = commands.add_parser("burst-load", help="Send a bounded, read-only HTTPS GET burst to one service URL.")
    load.add_argument("--target-url", required=True)
    load.add_argument("--requests", type=int, default=200)
    load.add_argument("--workers", type=int, default=8)
    load.add_argument("--duration", type=int, default=30,
                      help="Maximum run time before workers stop issuing requests")
    load.add_argument("--timeout", type=float, default=3)
    load.add_argument("--execute", action="store_true", help="Send the GET requests")
    load.set_defaults(handler=burst_load)

    noise = commands.add_parser("noise-storm", help="Send a bounded monitoring-namespace alert batch to Alertmanager.")
    noise.add_argument("--alertmanager-url", required=True)
    noise.add_argument("--count", type=int, default=30, help=f"Number of alerts (1-{MAX_NOISE_ALERTS}, default: 30)")
    noise.add_argument("--duration", type=int, default=120)
    noise.add_argument("--execute", action="store_true", help="Send synthetic monitoring alerts")
    noise.set_defaults(handler=noise_storm)
    return root


def main(argv: list[str] | None = None) -> int:
    args = parser().parse_args(argv)
    if args.scenario == "oom-leak" and not 30 <= args.ttl <= 3600:
        raise BenchError("The OOM fixture retention must be between 30 and 3600 seconds")
    if args.scenario == "redis-outage" and not 5 <= args.duration <= 300:
        raise BenchError("The Redis outage duration must be between 5 and 300 seconds")
    if args.scenario == "burst-load" and not (1 <= args.requests <= 5000 and 1 <= args.workers <= 32
                                                and 1 <= args.duration <= 300 and 0.25 <= args.timeout <= 10):
        raise BenchError("Load must be limited to 1–5000 requests, 1–32 workers, 1–300s and a 0.25–10s timeout")
    if args.scenario == "noise-storm" and not (1 <= args.count <= MAX_NOISE_ALERTS and 10 <= args.duration <= 300):
        raise BenchError(f"Noise is limited to 1–{MAX_NOISE_ALERTS} alerts retained for 10–300 seconds")
    args.handler(args)
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except BenchError as error:
        print(f"chaos-bench: {error}", file=sys.stderr)
        raise SystemExit(2) from None
