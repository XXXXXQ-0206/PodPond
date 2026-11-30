"""Lightweight OpenMetrics/Prometheus instrumentation for PodPond control plane."""

from __future__ import annotations

from collections import Counter
from threading import Lock


def _escape_label(value: str) -> str:
    return value.replace("\\", "\\\\").replace('"', '\\"').replace("\n", "\\n")


class ConsoleMetrics:
    """In-process atomic counters exported at /metrics in Prometheus text format."""

    def __init__(self) -> None:
        self._lock = Lock()
        self._http_requests: Counter[tuple[str, str, str]] = Counter()
        self._http_duration_sum: Counter[tuple[str, str]] = Counter()
        self._http_duration_count: Counter[tuple[str, str]] = Counter()
        self._sse_active = 0
        self._alerts_received = 0
        self._alerts_suppressed: Counter[str] = Counter()
        self._approvals: Counter[str] = Counter()
        self._relay_jobs: Counter[str] = Counter()

    def record_http(self, method: str, path_template: str, status_code: int, duration_seconds: float) -> None:
        code = str(status_code)
        elapsed = max(0.0, float(duration_seconds))
        with self._lock:
            self._http_requests[(method, path_template, code)] += 1
            self._http_duration_sum[(method, path_template)] += elapsed
            self._http_duration_count[(method, path_template)] += 1

    def inc_sse(self) -> None:
        with self._lock:
            self._sse_active += 1

    def dec_sse(self) -> None:
        with self._lock:
            self._sse_active = max(0, self._sse_active - 1)

    def record_alerts(self, received: int, suppressed_rules: list[str]) -> None:
        with self._lock:
            self._alerts_received += max(0, received)
            for rule in suppressed_rules:
                self._alerts_suppressed[rule] += 1

    def record_approval(self, decision: str) -> None:
        with self._lock:
            self._approvals[decision] += 1

    def record_relay_job(self, outcome: str) -> None:
        with self._lock:
            self._relay_jobs[outcome] += 1

    def render(self, *, active_threads: int = 0, queued_jobs: int = 0, pending_approvals: int = 0) -> str:
        lines: list[str] = []
        with self._lock:
            http_req = dict(self._http_requests)
            dur_sum = dict(self._http_duration_sum)
            dur_cnt = dict(self._http_duration_count)
            sse_active = self._sse_active
            alerts_rx = self._alerts_received
            suppressed = dict(self._alerts_suppressed)
            approvals = dict(self._approvals)
            relay_jobs = dict(self._relay_jobs)

        lines.extend((
            "# HELP podpond_http_requests_total Total HTTP requests processed by the control plane.",
            "# TYPE podpond_http_requests_total counter",
        ))
        for (method, path, status), count in sorted(http_req.items()):
            lines.append(
                f'podpond_http_requests_total{{method="{_escape_label(method)}",'
                f'path="{_escape_label(path)}",status="{_escape_label(status)}"}} {count}'
            )

        lines.extend((
            "# HELP podpond_http_request_duration_seconds Total request latency accumulated by route.",
            "# TYPE podpond_http_request_duration_seconds counter",
        ))
        for (method, path), total in sorted(dur_sum.items()):
            lines.append(
                f'podpond_http_request_duration_seconds_sum{{method="{_escape_label(method)}",'
                f'path="{_escape_label(path)}"}} {total:.6f}'
            )
            lines.append(
                f'podpond_http_request_duration_seconds_count{{method="{_escape_label(method)}",'
                f'path="{_escape_label(path)}"}} {dur_cnt[(method, path)]}'
            )

        lines.extend((
            "# HELP podpond_sse_connections_active Currently open operator SSE event streams.",
            "# TYPE podpond_sse_connections_active gauge",
            f"podpond_sse_connections_active {sse_active}",
            "# HELP podpond_threads_active Active diagnostic threads in console projection.",
            "# TYPE podpond_threads_active gauge",
            f"podpond_threads_active {active_threads}",
            "# HELP podpond_jobs_queued Currently queued diagnostic observation jobs.",
            "# TYPE podpond_jobs_queued gauge",
            f"podpond_jobs_queued {queued_jobs}",
            "# HELP podpond_pending_approvals Currently awaiting HITL approval proposals.",
            "# TYPE podpond_pending_approvals gauge",
            f"podpond_pending_approvals {pending_approvals}",
            "# HELP podpond_alerts_received_total Total alerts received from Alertmanager webhooks.",
            "# TYPE podpond_alerts_received_total counter",
            f"podpond_alerts_received_total {alerts_rx}",
            "# HELP podpond_alerts_suppressed_total Alerts suppressed by the Fast Path deduplicator.",
            "# TYPE podpond_alerts_suppressed_total counter",
        ))
        for rule, count in sorted(suppressed.items()):
            lines.append(f'podpond_alerts_suppressed_total{{rule="{_escape_label(rule)}"}} {count}')

        lines.extend((
            "# HELP podpond_approvals_total Operator HITL proposal decisions.",
            "# TYPE podpond_approvals_total counter",
        ))
        for decision, count in sorted(approvals.items()):
            lines.append(f'podpond_approvals_total{{decision="{_escape_label(decision)}"}} {count}')

        lines.extend((
            "# HELP podpond_relay_jobs_total Model relay inference jobs by terminal outcome.",
            "# TYPE podpond_relay_jobs_total counter",
        ))
        for outcome, count in sorted(relay_jobs.items()):
            lines.append(f'podpond_relay_jobs_total{{outcome="{_escape_label(outcome)}"}} {count}')

        return "\n".join(lines) + "\n"


def _percentile(values: list[float], ratio: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    index = min(len(ordered) - 1, max(0, int((len(ordered) * ratio + 0.999999) // 1) - 1))
    return round(float(ordered[index]), 1)


def compute_live_benchmark(state: dict, console_metrics: ConsoleMetrics | None = None) -> dict:
    """Aggregate live runtime performance, Fast Path filtering, token usage, and authorization mix."""
    from datetime import datetime, UTC
    from math import ceil

    snapshot = state.get("snapshot", {})
    threads = snapshot.get("threads", [])
    proposals = list((state.get("proposals") or {}).values())
    raw_alerts = int(snapshot.get("rawAlertCount") or 0)
    suppressed_count = int(snapshot.get("suppressedCount") or 0)
    filter_rate_pct = round(100.0 * suppressed_count / raw_alerts, 2) if raw_alerts > 0 else 0.0

    thread_durations = [
        float(row["durationMs"])
        for row in threads
        if isinstance(row.get("durationMs"), (int, float)) and row["durationMs"] > 0
    ]
    proposal_e2e: list[float] = []
    for prop in proposals:
        created, finished = prop.get("createdAt"), prop.get("finishedAt")
        if not isinstance(created, str) or not isinstance(finished, str):
            continue
        try:
            delta_ms = (datetime.fromisoformat(finished) - datetime.fromisoformat(created)).total_seconds() * 1000.0
            if delta_ms >= 0:
                proposal_e2e.append(round(delta_ms, 1))
        except ValueError:
            continue

    recent_samples = [
        {
            "threadId": row["id"],
            "target": row.get("target", ""),
            "alertName": row.get("alertName", ""),
            "status": row.get("status", ""),
            "durationMs": float(row.get("durationMs") or 0),
            "tokens": int(row.get("totalTokens") or 0),
            "createdAt": row.get("createdAt", ""),
        }
        for row in sorted(threads, key=lambda item: str(item.get("createdAt") or ""))[-20:]
    ]

    suppression_by_rule: Counter[str] = Counter()
    for row in snapshot.get("suppressedAlerts") or []:
        if rule := row.get("rule"):
            suppression_by_rule[str(rule)] += 1

    policy_mix: Counter[str] = Counter()
    for prop in proposals:
        status_key = str(prop.get("autoReviewStatus") or prop.get("reviewPolicy") or "manual")
        policy_mix[status_key] += 1

    total_tokens = sum(int(row.get("totalTokens") or 0) for row in threads)
    resolved_count = sum(1 for row in threads if row.get("status") == "resolved")
    pending_approvals = sum(1 for row in threads if row.get("pendingApproval"))

    ordered_diag = sorted(thread_durations)
    p50_ms = ordered_diag[max(0, ceil(len(ordered_diag) * 0.5) - 1)] if ordered_diag else 0.0
    p95_ms = ordered_diag[max(0, ceil(len(ordered_diag) * 0.95) - 1)] if ordered_diag else 0.0
    mean_diag_ms = round(sum(ordered_diag) / len(ordered_diag), 1) if ordered_diag else 0.0
    mean_e2e_ms = round(sum(proposal_e2e) / len(proposal_e2e), 1) if proposal_e2e else 0.0

    http_total = 0
    if console_metrics is not None:
        with console_metrics._lock:
            http_total = sum(console_metrics._http_requests.values())

    return {
        "generatedAt": datetime.now(UTC).isoformat(timespec="seconds"),
        "summary": {
            "rawAlertCount": raw_alerts,
            "suppressedCount": suppressed_count,
            "filterRatePct": filter_rate_pct,
            "totalThreads": len(threads),
            "resolvedThreads": resolved_count,
            "pendingApprovals": pending_approvals,
            "totalProposals": len(proposals),
            "totalTokens": total_tokens,
            "meanTokensPerThread": round(total_tokens / len(threads), 1) if threads else 0.0,
            "httpRequests": http_total,
        },
        "latency": {
            "diagnosticCount": len(ordered_diag),
            "p50Ms": round(p50_ms, 1),
            "p95Ms": round(p95_ms, 1),
            "meanMs": mean_diag_ms,
            "proposalE2EMeanMs": mean_e2e_ms,
            "recentSamples": recent_samples,
        },
        "suppressionByRule": dict(suppression_by_rule),
        "policyMix": dict(policy_mix),
    }
