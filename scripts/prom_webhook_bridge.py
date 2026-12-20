"""Relay active alerts from the K3s Prometheus into the local hot-reload Alertmanager webhook."""

from __future__ import annotations

import hashlib
import os
import signal
import sys
import time

import httpx


def _fingerprint(labels: dict[str, str]) -> str:
    raw = "|".join(f"{k}={labels[k]}" for k in sorted(labels))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:16]


def main() -> int:
    prom_url = os.environ.get("PODPOND_PROMETHEUS_URL", "http://127.0.0.1:19090").rstrip("/")
    webhook_url = os.environ.get("PODPOND_WEBHOOK_URL", "http://127.0.0.1:8000/api/v1/webhooks/alertmanager")
    token = os.environ["PODPOND_ALERTMANAGER_TOKEN"]
    interval = float(os.environ.get("PODPOND_BRIDGE_INTERVAL", "5"))

    running = True

    def stop(*_args):
        nonlocal running
        running = False

    signal.signal(signal.SIGINT, stop)
    signal.signal(signal.SIGTERM, stop)

    known_firing: dict[str, tuple[dict[str, str], str]] = {}
    last_push: dict[str, float] = {}

    with httpx.Client(trust_env=False, timeout=5.0) as client:
        while running:
            try:
                resp = client.get(f"{prom_url}/api/v1/alerts")
                resp.raise_for_status()
                alerts = resp.json().get("data", {}).get("alerts", [])
                now = time.monotonic()
                current_firing: dict[str, tuple[dict[str, str], str]] = {}
                outbound: list[dict] = []
                next_push = dict(last_push)
                for item in alerts:
                    if item.get("state") != "firing":
                        continue
                    labels = {str(k): str(v) for k, v in (item.get("labels") or {}).items()}
                    if labels.get("namespace") != "demo-app":
                        continue
                    fp = _fingerprint(labels)
                    starts_at = str(item.get("activeAt") or "")
                    current_firing[fp] = (labels, starts_at)
                    if fp not in known_firing or now - last_push.get(fp, 0.0) >= 45.0:
                        outbound.append({
                            "status": "firing",
                            "fingerprint": fp,
                            "labels": labels,
                            "annotations": item.get("annotations") or {},
                            "startsAt": starts_at,
                        })
                        next_push[fp] = now

                for fp, (labels, starts_at) in list(known_firing.items()):
                    if fp not in current_firing:
                        outbound.append({
                            "status": "resolved",
                            "fingerprint": fp,
                            "labels": labels,
                            "startsAt": starts_at,
                        })
                        next_push.pop(fp, None)

                if outbound:
                    push = client.post(
                        webhook_url,
                        headers={"Authorization": f"Bearer {token}"},
                        json={"alerts": outbound},
                    )
                    print(
                        f"[bridge] forwarded {len(outbound)} alert(s) -> {push.status_code}",
                        flush=True,
                    )
                    if push.is_success:
                        known_firing = current_firing
                        last_push = next_push
                    else:
                        print(
                            f"[bridge] webhook rejected batch (status={push.status_code}); will retry",
                            file=sys.stderr,
                            flush=True,
                        )
                else:
                    known_firing = current_firing
                    last_push = next_push
            except Exception as exc:
                print(f"[bridge] poll skipped: {exc}", file=sys.stderr, flush=True)
            for _ in range(int(interval * 5)):
                if not running:
                    break
                time.sleep(0.2)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
