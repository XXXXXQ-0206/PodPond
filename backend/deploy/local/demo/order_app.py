import json
import os
import socket
import threading
from collections import Counter
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit


REDIS_HOST = os.environ.get("REDIS_HOST", "redis-store")
CGROUP = Path("/sys/fs/cgroup")
COUNTERS = Counter({(path, code): 0 for path in ("/health", "/readyz") for code in (200, 503)})
COUNTER_LOCK = threading.Lock()


def redis_ready():
    try:
        with socket.create_connection((REDIS_HOST, 6379), timeout=0.5) as connection:
            connection.sendall(b"*1\r\n$4\r\nPING\r\n")
            with connection.makefile("rb") as response:
                return response.readline(8) == b"+PONG\r\n"
    except OSError:
        return False


def cgroup_stats(filename):
    try:
        with (CGROUP / filename).open(encoding="ascii") as source:
            return {key: int(value) for key, value in (line.split() for line in source)}
    except (OSError, ValueError):
        return {}


def metrics():
    lines = []
    cpu_us = cgroup_stats("cpu.stat").get("usage_usec")
    if cpu_us is not None:
        lines.extend(("# TYPE container_cpu_usage_seconds_total counter",
                      f"container_cpu_usage_seconds_total {cpu_us / 1_000_000:.6f}"))
    try:
        current = int((CGROUP / "memory.current").read_text(encoding="ascii"))
        inactive = cgroup_stats("memory.stat").get("inactive_file", 0)
        lines.extend(("# TYPE container_memory_working_set_bytes gauge",
                      f"container_memory_working_set_bytes {max(0, current - inactive)}"))
    except (OSError, ValueError):
        pass
    lines.extend(("# TYPE podpond_order_redis_available gauge",
                  f"podpond_order_redis_available {int(redis_ready())}",
                  "# TYPE http_requests_total counter"))
    with COUNTER_LOCK:
        lines.extend(f'http_requests_total{{path="{path}",code="{code}"}} {count}'
                     for (path, code), count in sorted(COUNTERS.items()))
    return ("\n".join(lines) + "\n").encode("ascii")


class OrderAPI(BaseHTTPRequestHandler):
    def setup(self):
        self.request.settimeout(3)
        super().setup()

    def do_GET(self):
        path = urlsplit(self.path).path
        if path == "/metrics":
            self.respond(200, "text/plain; version=0.0.4; charset=utf-8", metrics())
            return
        if path == "/livez":
            self.respond(200, "text/plain", b"alive\n")
            return
        if path in ("/health", "/readyz"):
            ready = redis_ready()
            status = 200 if ready else 503
            with COUNTER_LOCK:
                COUNTERS[path, status] += 1
            if path == "/health" or not ready:
                print(f"order-api path={path} status={status} redis={'ready' if ready else 'unavailable'}", flush=True)
            payload = json.dumps({"service": "order-api", "redis": "ready" if ready else "unavailable"}).encode("ascii")
            self.respond(status, "application/json", payload)
            return
        self.respond(404, "text/plain", b"not found\n")

    def log_message(self, *_):
        pass

    def respond(self, status, content_type, body):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


if __name__ == "__main__":
    ThreadingHTTPServer(("0.0.0.0", 8080), OrderAPI).serve_forever()
