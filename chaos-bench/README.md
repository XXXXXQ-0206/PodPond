# Chaos Bench

Chaos Bench is a standalone Python CLI. It does not import the PodPond API, share the desktop process, or call operator/Worker routes. Every command prints its selected target and limits. Cluster access requires an explicit `--context`. Kubernetes mutations are restricted to `demo-app/redis-store` or one disposable `podpond-chaos-oom-*` Job.

Install Python 3.11+ and `kubectl`. Configure an operator kubeconfig with the demo namespace permissions and read access to the `demo-app` Namespace object. Run the tool from the project root.

```powershell
python chaos-bench/chaos_bench.py oom-leak --kubeconfig .\demo.kubeconfig --context podpond-demo
python chaos-bench/chaos_bench.py redis-outage --kubeconfig .\demo.kubeconfig --context podpond-demo --duration 45
python chaos-bench/chaos_bench.py burst-load --target-url https://order.example.internal/health --requests 300 --workers 8 --duration 30
python chaos-bench/chaos_bench.py noise-storm --alertmanager-url https://alerts.example.internal --count 50
```

These commands only preview the selected, bounded operation. The two resource-changing scenarios also perform Kubernetes server-side dry-run admission checks. To create a short-lived OOM fixture, provide both `--execute` and `--confirm-demo-oom`.

```powershell
python chaos-bench/chaos_bench.py oom-leak --kubeconfig .\demo.kubeconfig --context podpond-demo --execute --confirm-demo-oom --ttl 300
```

The fixture creates a disposable Job separate from the `order-api` Deployment. It has a 32 MiB memory limit, a 120-second active deadline, no service-account token, and a TTL for the completed Job. Verify `OOMKilled` in the fixture Pod's container termination status. To include that Pod in live diagnosis, configure the monitoring alert to carry `namespace="demo-app"` and `pod` with the fixture Pod name. The fixture's `podpond.io/target` label is metadata for recognizing the demo fixture. An approval affecting `order-api` requires evidence from the actual workload.

Scale the dedicated Redis workload only during a short failure test. The CLI checks its UID and resource version, dry-runs the exact scale change, records the previous single replica, waits for the bounded duration, re-reads the current identity and state, and restores one replica. `--execute` must be paired with `--confirm-redis-outage`.

```powershell
python chaos-bench/chaos_bench.py redis-outage --kubeconfig .\demo.kubeconfig --context podpond-demo --execute --confirm-redis-outage --duration 45
```

The load command sends only HTTP GET requests to the explicit URL, caps concurrency at 32 workers, requests at 5000, execution at 300 seconds, and each response timeout at 10 seconds. HTTP is allowed only for loopback service forwards. Live Redis and load acceptance depends on instrumentation and site alert rules that forward `namespace="demo-app"` with a `deployment`, `workload`, or `pod` label. Verify that the target alert fires during the run and that PodPond records evidence for the expected workload.

Alert noise goes to Alertmanager's `/api/v2/alerts` endpoint with synthetic `namespace="monitoring"` labels. A run defaults to 30 alerts and is limited to 256. The firing window is 10–300 seconds. Configure a receiver to forward those alerts to PodPond, and keep each webhook notification within PodPond's 256-alert limit, including alerts grouped from earlier runs. Alertmanager acceptance only confirms intake. Verify the Fast Path counters and absence of new threads in PodPond to confirm filtering.

An interrupted Redis simulation restores the captured replica setting when the CLI can still reach Kubernetes. If the deployment is replaced or changed by another actor, the CLI preserves that newer resource state and reports that manual review is required.
