"""Measure PodPond and an isolated Single ReAct Agent baseline under identical loopback adapters."""

import argparse
import asyncio
import hashlib
import json
import math
import platform
import socket
from datetime import UTC, datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter

import httpx
import uvicorn
from fastapi import FastAPI

from app.console import _cascade_note
from test_console_api import FakeCluster, alert
from test_norma_integration import DrilldownCascadeCluster, estimate_tokens, run_worker_case


def _build_baseline_app(cluster: FakeCluster) -> FastAPI:
    baseline_app = FastAPI()

    @baseline_app.post("/model/complete")
    async def model_complete(payload: dict) -> dict:
        prompt_tokens = estimate_tokens(payload, 48)
        summary = "Observed target deployment without Fast Path or Spill summarization."
        completion_tokens = estimate_tokens({"role": "assistant", "content": summary}, 16)
        return {
            "summary": summary,
            "usage": {"prompt_tokens": prompt_tokens, "completion_tokens": completion_tokens},
        }

    @baseline_app.post("/react/handle-batch")
    async def handle_batch(payload: dict) -> dict:
        alerts = payload.get("alerts", [])
        total_tokens = 0
        diagnostics = 0
        async with httpx.AsyncClient(base_url=payload["modelOrigin"], timeout=10, trust_env=False) as client:
            for item in alerts:
                labels = item.get("labels", {})
                target = labels.get("deployment") or labels.get("pod") or "order-api"
                readiness = await cluster.observe(target, "readiness")
                logs = await cluster.observe(target, "logs")
                diagnostics += 2
                # Naive ReAct without Spill compression injects all raw container log lines into context.
                raw_lines = (logs.spill or {}).get("lines", [])
                resp = await client.post("/model/complete", json={
                    "alert": item,
                    "readiness": readiness.output,
                    "rawLogs": raw_lines,
                })
                resp.raise_for_status()
                usage = resp.json()["usage"]
                total_tokens += usage["prompt_tokens"] + usage["completion_tokens"]
        return {
            "received": len(alerts),
            "filtered": 0,
            "diagnostics": diagnostics,
            "tokens": total_tokens,
        }

    return baseline_app


async def run_baseline_case() -> dict:
    cluster = FakeCluster()
    app = _build_baseline_app(cluster)
    server = uvicorn.Server(uvicorn.Config(app, log_level="error", ws="none", loop="asyncio", proxy_headers=False))
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        origin = f"http://127.0.0.1:{listener.getsockname()[1]}"
        serving = asyncio.create_task(server.serve(sockets=[listener]))
        try:
            async with asyncio.timeout(10):
                while not server.started:
                    await asyncio.sleep(0.01)
            candidate = alert()
            watch = {**candidate, "labels": {**candidate["labels"], "alertname": "Watchdog"}}
            incoming = [candidate] + [candidate] * 24 + [alert(namespace="monitoring")] * 24 + [watch] * 15
            started = perf_counter()
            async with httpx.AsyncClient(base_url=origin, timeout=30, trust_env=False) as client:
                response = await client.post("/react/handle-batch", json={
                    "alerts": incoming,
                    "modelOrigin": origin,
                })
                response.raise_for_status()
                data = response.json()
            elapsed_ms = round((perf_counter() - started) * 1000, 2)
            return {
                "alertToVerificationMs": elapsed_ms,
                "received": data["received"],
                "filtered": data["filtered"],
                "diagnostics": data["diagnostics"],
                "tokens": data["tokens"],
            }
        finally:
            server.should_exit = True
            await asyncio.wait_for(serving, timeout=10)


async def measure_cascade_accuracy() -> dict:
    cluster = DrilldownCascadeCluster()
    snap_obj = await cluster.snapshot()
    snapshot = {"pods": snap_obj.pods, "threads": []}
    podpond_note = _cascade_note(snapshot, "order-api")
    podpond_hit = "redis-store" in podpond_note

    # Single-target naive ReAct inspects only the alerting deployment logs without cluster-wide topology hint.
    logs = await cluster.observe("order-api", "logs")
    naive_text = json.dumps(logs.output) + json.dumps((logs.spill or {}).get("lines", []))
    baseline_hit = "redis-store" in naive_text
    return {
        "podpondMatched": podpond_hit,
        "baselineMatched": baseline_hit,
        "podpondLabel": "1/1 命中（识别 redis-store 级联）" if podpond_hit else "0/1 未识别",
        "baselineLabel": "1/1 命中" if baseline_hit else "0/1 仅排查单目标",
    }


def _percentile(values: list[float], pct: float) -> float:
    ordered = sorted(values)
    idx = max(0, min(len(ordered) - 1, math.ceil(len(ordered) * pct) - 1))
    return round(ordered[idx], 2)


async def benchmark(binary: Path, runs: int) -> tuple[list[dict], dict]:
    with TemporaryDirectory(prefix="podpond-benchmark-") as directory:
        samples = []
        baseline_runs = []
        for index in range(runs):
            trial = Path(directory) / f"run-{index + 1}"
            trial.mkdir()
            sample = await run_worker_case(
                trial, binary, entrypoint="alertmanager", suggest_scale=True, alert_mix=True, meter_tokens=True,
            )
            baseline = await run_baseline_case()
            sample["baselineAlertToVerificationMs"] = baseline["alertToVerificationMs"]
            sample["baselineDiagnostics"] = baseline["diagnostics"]
            sample["baselineTokens"] = baseline["tokens"]
            samples.append(sample)
            baseline_runs.append(baseline)
        cascade = await measure_cascade_accuracy()

    podpond_times = [s["alertToVerificationMs"] for s in samples]
    baseline_times = [b["alertToVerificationMs"] for b in baseline_runs]
    podpond_received = sum(s["received"] for s in samples)
    podpond_filtered = sum(s["filtered"] for s in samples)
    baseline_received = sum(b["received"] for b in baseline_runs)
    baseline_filtered = sum(b["filtered"] for b in baseline_runs)

    comparison = {
        "methodology": "同批 64 条混合告警、同一模拟集群适配器、统一报文字符估测公式（len // 4）及固定模型响应下的隔离实测（单 ReAct 对照组无 Fast Path 抑制与 Spill 日志压缩）",
        "podpond": {
            "p95Ms": _percentile(podpond_times, 0.95),
            "meanMs": round(sum(podpond_times) / len(podpond_times), 2),
            "meanTokens": round(sum(s["tokens"] for s in samples) / len(samples), 1),
            "filterRatePct": round(100.0 * podpond_filtered / podpond_received, 2),
            "meanDiagnostics": round(sum(s["diagnostics"] for s in samples) / len(samples), 1),
            "cascadeMatch": cascade["podpondLabel"],
        },
        "baseline": {
            "p95Ms": _percentile(baseline_times, 0.95),
            "meanMs": round(sum(baseline_times) / len(baseline_times), 2),
            "meanTokens": round(sum(b["tokens"] for b in baseline_runs) / len(baseline_runs), 1),
            "filterRatePct": round(100.0 * baseline_filtered / baseline_received, 2),
            "meanDiagnostics": round(sum(b["diagnostics"] for b in baseline_runs) / len(baseline_runs), 1),
            "cascadeMatch": cascade["baselineLabel"],
        },
    }
    return samples, comparison


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--worker", required=True, type=Path, help="Path to the current compiled Go Worker")
    parser.add_argument("--runs", type=int, default=20, help="Sequential repetitions, 1 to 100")
    parser.add_argument("--output", required=True, type=Path, help="Write raw JSON samples to this file")
    options = parser.parse_args()
    if not 1 <= options.runs <= 100:
        parser.error("--runs must be between 1 and 100")

    binary = options.worker.resolve(strict=True)
    with binary.open("rb") as stream:
        fingerprint = hashlib.file_digest(stream, "sha256").hexdigest()
    samples, comparison = asyncio.run(benchmark(binary, options.runs))
    report = {
        "generatedAt": datetime.now(UTC).isoformat(timespec="seconds"),
        "environment": {
            "system": platform.system(),
            "architecture": platform.machine(),
            "python": platform.python_version(),
            "workerSha256": fingerprint,
        },
        "comparison": comparison,
        "samples": samples,
    }
    options.output.parent.mkdir(parents=True, exist_ok=True)
    options.output.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Wrote {len(samples)} verified comparison samples to {options.output}")


if __name__ == "__main__":
    main()
