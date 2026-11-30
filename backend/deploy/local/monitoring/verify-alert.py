import argparse
import json
import socket
import subprocess
import time
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from urllib.parse import quote
from urllib.request import ProxyHandler, build_opener


def kube(args, *command):
    return subprocess.run([*args, *command], check=True, capture_output=True, text=True, timeout=15).stdout


def deadline_loop(seconds, check):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if check():
            return True
        time.sleep(1)
    return False


def local_health(port):
    opener = build_opener(ProxyHandler({}))
    try:
        with opener.open(f"http://127.0.0.1:{port}/health", timeout=2) as response:
            return json.load(response) == {"service": "order-api", "redis": "ready"}
    except OSError:
        return False


def probe_health(port):
    burst_start = time.monotonic()
    with ThreadPoolExecutor(max_workers=4) as pool:
        in_flight = deque()
        for count in range(288):
            if len(in_flight) == 4 and not in_flight.popleft().result():
                raise RuntimeError("A health probe failed during alert acceptance")
            time.sleep(max(0, burst_start + count / 16 - time.monotonic()))
            in_flight.append(pool.submit(local_health, port))
        if not all(probe.result() for probe in in_flight):
            raise RuntimeError("A health probe failed during alert acceptance")


def fire_live_alert(args):
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
    started = datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
    prom_path = "/api/v1/namespaces/monitoring/services/http:podpond-prometheus:9090/proxy/api/v1/query"
    manager_path = "/api/v1/namespaces/monitoring/services/http:podpond-alertmanager:9093/proxy/api/v2/alerts"
    counter_query = 'up{job="podpond-order-api",namespace="demo-app"}'
    result = json.loads(kube(args, "get", "--raw", f"{prom_path}?query={quote(counter_query)}"))
    if not any(item["value"][1] == "1" for item in result["data"]["result"]):
        raise RuntimeError("Prometheus has no live order-api scrape target")

    def matching_alert():
        alerts = json.loads(kube(args, "get", "--raw", manager_path))
        return any(
            row["labels"].get("alertname") == "DemoOrderApiHighTraffic"
            and row["labels"].get("namespace") == "demo-app"
            and row["labels"].get("workload") == "order-api"
            and row["status"]["state"] == "active"
            and row["startsAt"] >= started
            for row in alerts
        )

    forward = subprocess.Popen(
        [*args, "-n", "demo-app", "port-forward", "--address=127.0.0.1",
         "service/order-api", f"{port}:8080"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        if not deadline_loop(12, lambda: forward.poll() is None and local_health(port)):
            raise RuntimeError("Loopback order-api forward did not become ready")
        probe_health(port)
        if not deadline_loop(50, matching_alert):
            raise RuntimeError("Alertmanager did not receive a new DemoOrderApiHighTraffic firing alert")
        print("Prometheus firing alert arrived at Alertmanager.")

        def delivered():
            lines = kube(args, "-n", "podpond-system", "logs", "deployment/podpond-api", f"--since-time={started}")
            return any("POST /api/v1/webhooks/alertmanager " in line and " 202 " in line for line in lines.splitlines())

        if not deadline_loop(30, delivered):
            raise RuntimeError("PodPond did not acknowledge an Alertmanager webhook")
        print("PodPond accepted the Alertmanager webhook with HTTP 202.")
    finally:
        forward.terminate()
        try:
            forward.wait(timeout=5)
        except subprocess.TimeoutExpired:
            forward.kill()
            forward.wait(timeout=5)


def main():
    parser = argparse.ArgumentParser(description="Verify a local PodPond alert using bounded demo health probes.")
    parser.add_argument("--kubeconfig", required=True)
    config = parser.parse_args()
    args = ["kubectl", "--kubeconfig", config.kubeconfig, "--context", "podpond-local", "--request-timeout=10s"]
    nodes = json.loads(kube(args, "get", "nodes", "-o", "json"))["items"]
    if [node["metadata"]["name"] for node in nodes] != ["podpond-local"]:
        raise SystemExit("The selected cluster is not the dedicated podpond-local node.")
    fire_live_alert(args)


if __name__ == "__main__":
    main()
