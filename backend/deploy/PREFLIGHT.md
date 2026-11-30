# PodPond K3s preflight

Run from the repository root with Python 3 and `kubectl`. Select a kubeconfig and context explicitly. Run from a host that reaches the three private HTTPS listeners, including the cluster-only Worker listener. For the Worker listener, a local port-forward to its ClusterIP Service is also suitable when paired with `--connect-to`.

```sh
python backend/deploy/preflight.py \
  --kubeconfig /path/to/kubeconfig.yaml --context podpond-production \
  --operator-url https://podpond.example.internal \
  --alerts-url https://podpond-alerts.example.internal \
  --worker-url https://podpond-workers.example.internal \
  --ca-bundle /path/to/gateway-ca.pem
```

The command checks the K3s server, both namespaces, current rollout and running Pod identities, bound permissions, bundled storage, the API health checks, and anonymous HTTPS routing. It checks that both demo Deployments exist and that `order-api` has a memory limit and retained, owned ReplicaSet history. A prior revision with the same image reports that image rollback is inapplicable. The context needs get and list access for these resources and the API Service proxy, plus impersonation of the named ServiceAccounts and their Kubernetes groups for `kubectl auth can-i`.

The command reads Kubernetes state and submits authorization reviews. Its anonymous gateway probes use unusable Worker identities and lease references and follow no redirects. The desktop relay ticket endpoint must respond with HTTP 401 at the operator gateway. The WebSocket Upgrade probe omits the relay subprotocol and must receive HTTP 403 before a session opens. The Alertmanager and Worker gateways must return HTTP 404 for both paths. The Worker gateway must route the lease-fenced progress endpoint used to persist Norma team status. The command reports failed checks and exits with status 1.

- Supply `--external-postgres` or `--external-redis` individually when that service is managed separately. The command checks its connectivity through API readiness. The Watchdog and executor need network access to the same external services.
- Supply `--connect-to HOST=IP` to connect through a chosen IP while validating the hostname and TLS certificate. Repeat for distinct hosts. Use the forwarded TCP port in the matching gateway URL when checking a local tunnel.
- The private CA PEM file is optional with a gateway signed by the default trust store. Keep usernames, access tokens and keys out of gateway URLs. The command reads Kubernetes metadata and prints only check labels and redacted errors.
- Set `PODPOND_PREFLIGHT_OPERATOR_TOKEN` in the process environment to an existing short-lived PodPond OIDC access token. The optional check sends it only to the operator HTTPS origin for `/api/v1/console/snapshot`. It counts distinct Norma Worker identities reporting within the last 45 seconds and compares that count to the running Pods. Worker identities are generated per process. Wait 45 seconds after a rollout or restart for old identities to age out. The command reports `SKIP` when no bearer token is supplied.

## End-to-end acceptance

Use the intended release of the Windows client, the target site's private DNS and trust chain, a test operator account, and the configured monitoring stack. Start with the preflight command above. Record the kubeconfig context, deployment image digests, desktop version, UTC time, and the IDs of test incidents and proposals. Keep access tokens, webhook credentials, model keys, and raw diagnostic logs out of the acceptance record.

1. In PodPond, open **Control Plane Connection** under **Settings / Cluster & MCP** and sign in via the system browser. Verify that the desktop returns to the connected state with the test identity. Compare the Pod inventory with `kubectl --kubeconfig <file> --context <context> -n demo-app get pods` and open a container log for one designated test Pod.
2. Configure the intended provider locally in **Settings / Model & API**. Enable the local model relay in the control plane settings and confirm that it reaches its ready state. Close the window to the tray. Use a dedicated Prometheus test alert rule with labels `namespace: demo-app` and `deployment: order-api`. Confirm that the alert reaches Alertmanager. Restore the desktop window and find the incident by its alert name. Verify the bounded Kubernetes observation, Prometheus samples when metrics are configured, a Norma Worker identity, and a model result on the same incident. Seeing the alert in PodPond confirms delivery through the configured receiver.
3. Keep the first test rule firing through one Alertmanager repeat interval so the next notification retains its fingerprint and start time. Verify that the Fast Path counts a duplicate without creating another incident. In a test window where no other desktop relays are enabled, disable the test relay and trigger a second test alert with a distinct name. Re-enable the relay on the same signed-in desktop. Verify that the second incident's queued diagnostic resumes and its result appears on that incident. For explicit `Last-Event-ID` verification, reconnect an authorized SSE client with the last recorded event ID and compare returned event IDs with the operator-visible timeline.
4. On a designated disposable `demo-app` workload, record its current desired replicas or other approved baseline. Follow the incident to the Router and open the generated YAML Diff. Confirm that the pending proposal leaves the live workload at its baseline. Reject a model proposal with a follow-up instruction to repeat the observation and preview a different change. Verify the original rejection in Router and audit, then open the linked diagnostic child and verify its Worker trace and distinct pending proposal. Confirm the workload is still at baseline. Approve a proposal for a change authorized by the site operator, then verify the changed field and readiness with `kubectl --kubeconfig <file> --context <context> -n demo-app rollout status deployment/<workload>`. Confirm the approver, proposal ID, execution result, and health check in the audit and Markdown postmortem. Restore the test workload baseline through the site's normal change process.

The preflight covers rollout readiness, effective RBAC for the listed requests, TLS and endpoint separation. The desktop checks exercise authenticated WSS transfer and the site's OIDC issuer. Record the Redis fallback and Watchdog lease-recovery drills from an isolated test deployment before accepting those failure modes for the site.

## NetworkPolicy acceptance

Use a designated test Pod in `demo-app` with an available TCP client such as BusyBox `nc`. Confirm the client can reach the site's designated demo Redis Pod on TCP 6379. Then check TCP connectivity to each ready `podpond-system` endpoint. Test both direct Pod IPs and ClusterIPs for the API (8000) and action executor (8001). Test the PostgreSQL (5432), Redis (6379), Norma Worker (8081) and Watchdog (8002) Pod IPs. With external storage, use the equivalent private service addresses and enforce the same source restrictions.

```sh
kubectl --kubeconfig <file> --context <context> -n podpond-system get pods,services -o wide
kubectl --kubeconfig <file> --context <context> -n demo-app exec <test-pod> -- nc -z -w 2 <endpoint-ip> <port>
```

The demo Redis probe should succeed. Each direct control-plane probe should fail from the demo Pod while the target remains Ready. A failed `kubectl exec` or a missing TCP client does not count as a denied connection. On the authorized paths, rerun the authenticated gateway, alert-to-Worker and approval checks above. They exercise the permitted Traefik, Worker, storage and executor routes. Record the tested source and endpoints with the site CNI.
