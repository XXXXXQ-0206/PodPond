# PodPond on K3s

PodPond runs in `podpond-system`. The observer can read `demo-app`. In that namespace the optional executor can patch the `order-api` Deployment and the scale subresources for `order-api` and `redis-store`. It lists ReplicaSets there to verify rollout history. The executor accepts typed proposals for bounded scaling, raising the `order-api` container memory limit, restoring that container's image from the previous owned revision, and restoring `redis-store` from zero to one replica. The Norma workers have no Kubernetes service account token. PostgreSQL persists incidents, proposals and audit records. Redis queues committed diagnostic IDs and notifies processes about new events. Workers fall back to the database queue when Redis is unreachable. A connected PodPond desktop supplies the model relay. When it disconnects, alert deduplication continues and pending model work waits for the relay.

## Images and prerequisites

Use the designated K3s context and verify that `demo-app` exists. Provision the `order-api` Deployment with an `order-api` container and an explicit memory limit. Retain a previous ReplicaSet revision for image rollback. Provision the `redis-store` Deployment for Redis recovery. Ensure the cluster enforces NetworkPolicy and has a StorageClass providing `ReadWriteOnce` PVCs. Build images for the cluster platform and push them to an accessible registry. Record the registry digest for each resulting image.

```sh
docker build -f backend/Dockerfile -t podpond-control-plane:0.1.0 backend
docker build -f backend/worker-go/Dockerfile -t podpond-worker:0.1.0 backend/worker-go
```

Create `backend/deploy-site/kustomization.yaml` using [the site overlay example](../deploy-site.example/kustomization.yaml). Set both registry names and replace each placeholder with the full digest in `sha256:<64 lowercase hex characters>` format. The control-plane digest applies to the API, executor and Watchdog. The other digest applies to Norma. Keep the site's TLS private keys and credentials in the separately provisioned Secrets.

```sh
kubectl kustomize backend/deploy-site
```

Verify all four Deployment images against the recorded registry digests. Apply the namespace and bring up storage as described below. The rendered runtime manifests carry the `podpond.io/install-phase` label on each resource, so the same overlay supports phased admission checks and rollout. Private gateway resources, site NetworkPolicies, and bundled storage are supplied by their existing manifests.

Run server admission for each phase on the chosen context once both namespaces exist. For example, check the API phase with the following command. Replace `api` with `executor`, `watchdog`, or `worker` to check those resources.

```sh
kubectl --kubeconfig <file> --context <context> apply --server-side --dry-run=server \
  -k backend/deploy-site -l podpond.io/install-phase=api
```

Remove `--dry-run=server` when deploying each phase in the order below. Wait for the API rollout before the Watchdog. Install the Worker after verifying its private HTTPS listener. Skip the executor phase if actions are disabled.

`data-services.yaml` provides one PostgreSQL and one Redis instance with persistent volumes for a single-cluster deployment. Use managed or independently backed-up services when recovery or availability requirements exceed this topology. PostgreSQL is authoritative for workflow state. Schedule backups and test restores before enabling live writes. Keep the API at one replica with the bundled migration-on-start entry point. For PostgreSQL configured with TLS, set AsyncPG connection parameters on the DSN. The same driver and connection URL cover migrations and application traffic.

## Secrets and worker settings

Create `podpond-storage` with `POSTGRES_PASSWORD` and `REDIS_PASSWORD` when using the bundled data services. PostgreSQL and Redis receive credentials from that Secret. Protect the namespace's Secrets using the cluster's secret manager and Kubernetes encryption at rest. Use separate arbitrary credentials for each service and percent-encode passwords in connection URLs.

Create `podpond-api` in `podpond-system` with the following keys.

| Key | Value |
| --- | --- |
| `PODPOND_DATABASE_URL` | `postgresql+asyncpg://podpond:<password>@podpond-postgres.podpond-system.svc:5432/podpond` with a role that can run Alembic in its dedicated database |
| `PODPOND_REDIS_URL` | `redis://:<password>@podpond-redis.podpond-system.svc:6379/0` for bundled Redis or a matching authenticated service URL |
| `PODPOND_OIDC_ISSUER` | Exact HTTPS issuer returned by discovery, with RS256 signing keys and JWKS on the issuer origin |
| `PODPOND_OIDC_AUDIENCE` | Audience assigned to the API access token |
| `PODPOND_ALERTMANAGER_TOKEN` | Independent random webhook bearer credential of at least 32 ASCII characters |
| `PODPOND_OIDC_ROLES_CLAIM` | Optional top-level array claim, default `roles` |
| `PODPOND_PROMETHEUS_URL` | Optional private base URL for fixed Prometheus range queries |
| `PODPOND_WORKER_TOKEN` | Required when enabling Norma |
| `PODPOND_MODEL_RELAY_TOKEN` | Required when enabling Norma, distinct from the worker token |
| `PODPOND_EXECUTOR_PREVIEW_URL` | Required when enabling actions, `http://podpond-action-executor.podpond-system.svc:8001` for the bundled internal executor |
| `PODPOND_EXECUTOR_SHARED_TOKEN` | Required when enabling actions |

Internal credentials must contain at least 32 ASCII characters with no whitespace. Create `podpond-worker` as a Secret with matching `PODPOND_WORKER_TOKEN` and `PODPOND_MODEL_RELAY_TOKEN` values when installing the worker. Create a separate ConfigMap of the same name with these keys, adapted to your private gateway.

```yaml
control-api-url: https://podpond-workers.example.internal
model-relay-url: https://podpond-workers.example.internal/api/v1/relay/v1
```

For a private CA, place public CA PEM certificates in the optional `podpond-worker-ca` ConfigMap under filenames such as `company-root.crt`. The Go Worker trusts these certificates alongside its image's standard trust store. Restart the deployment after changing the CA or the paired worker credentials. Configure desktop and Alertmanager trust for their respective private certificates. The model provider credential remains in the desktop's local model settings.

To trust a private CA for the API's outbound HTTPS connections to the IdP, Prometheus, or executor, create a ConfigMap `podpond-upstream-ca` in `podpond-system` with the PEM bundle under `ca-bundle.pem`. Merge [the optional Deployment patch](upstream-ca.patch.example) into your deployment overlay, or apply the strategic merge patch after installing the API. It sets `PODPOND_UPSTREAM_CA_BUNDLE` to the mounted public CA bundle and preserves the default trust roots and hostname verification. The Kubernetes client continues using its ServiceAccount CA. Restart the API when rotating the upstream CA.

```sh
kubectl --context <k3s-context> -n podpond-system patch deployment podpond-api \
  --type=strategic --patch-file backend/deploy/upstream-ca.patch.example
```

## Private HTTPS and network policy

The base Kubernetes Services are ClusterIP. Use [the opt-in Traefik routes](traefik-private.example.yaml) with Traefik v3 and its Kubernetes CRD provider. Replace the sample DNS names, ingress class and certificate Secret names. Each TLS Secret is in `podpond-system` and covers its corresponding DNS name. Publish the `podpond-https` listener only through your private gateway or VPN. Bind the `podpond-worker` listener only through [the example cluster-only Service](traefik-worker-service.example.yaml) and point the worker DNS name to that Service. Keep the worker listener off LoadBalancer, NodePort and host-port configurations. Desktop sessions, Alertmanager webhooks and worker credentials each use their own allowlisted host and route. The executor is reachable directly from the API over its internal ClusterIP and has no ingress route.

A dedicated Traefik Helm release named `podpond-private` in `kube-system` can use these values with chart v37.4.0. Connect TCP 443 on the private gateway to the resulting ClusterIP Service for the operator and Alertmanager. Keep other Traefik releases from loading these routes by configuring their CRD provider class. If an existing private controller already provides the boundaries, adapt the route and Service selectors to that controller.

```yaml
ingressClass:
  enabled: false
providers:
  kubernetesIngress:
    enabled: false
  kubernetesCRD:
    enabled: true
    ingressClass: podpond-private
    namespaces: [podpond-system]
service:
  type: ClusterIP
ports:
  web:
    expose: {default: false}
  websecure:
    expose: {default: false}
  podpond-https:
    port: 8445
    expose: {default: true}
    exposedPort: 443
    protocol: TCP
    transport:
      respondingTimeouts:
        writeTimeout: 0s
  podpond-worker:
    port: 8444
    expose: {default: false}
    exposedPort: 8444
    protocol: TCP
```

Preserve SSE streaming through the private gateway. Disable response buffering for `/api/v1/events/stream`, allow long-running responses, preserve the `Last-Event-ID` header and set the upstream idle timeout above 45 seconds. Allow `POST /api/v1/relay/session-ticket` and WebSocket upgrades on `GET /api/v1/relay/session` through the operator listener, preserving the `podpond-relay-v1` subprotocol. Avoid logging authorization or relay credential headers and WebSocket payloads.

The desktop uses a 20-second single-use ticket in the first WebSocket frame and renews the authenticated connection every few minutes. Each connection runs one model lease at a time. A disconnect releases unfinished leases for another authorized relay, and revoked devices lose their active session. Windows Electron verifies the operator hostname against Node's default and Windows system CA stores. Install the organization's trusted root on the desktop if the operator listener uses a private CA. The desktop only uses the legacy HTTP relay when a previous control plane returns 404 for the ticket route.

`/health/ready` reports HTTP 200 with `status: degraded` when Redis is the only failed dependency. The API remains routable so Workers can claim from PostgreSQL and SSE clients can replay the event journal. PostgreSQL and Kubernetes inventory failures still fail readiness.

Apply `storage-policy.yaml` with the bundled data services. Adapt [the private network policies](private-network-policies.example.yaml) against the actual ingress and DNS pod labels, Kubernetes Service and API endpoints, IdP endpoint or approved egress gateway, and internal worker Service IP. Add the Prometheus destination and port only when metrics are enabled. For external PostgreSQL or Redis, replace the selector rules with rules for the corresponding private endpoints. Provider-specific DNAT can change where ClusterIP traffic is matched. Verify allowed traffic on the target CNI after applying. For private routes on the selected controller, keep the namespace restricted to authorized workloads so unrelated pods cannot impersonate allowed selectors.

## Apply and verify

Run the [read-only K3s preflight](PREFLIGHT.md) after the services and private routes are ready. The command checks the explicitly selected context and reports the individual rollout or access checks that failed.

The Watchdog needs PostgreSQL and can publish recovered job IDs through Redis. Its Pod has no Kubernetes service account token and has no Service or ingress. It removes only original Spill log records older than `PODPOND_SPILL_RETENTION_DAYS` (default 30, valid 1–3650). The bounded cleanup runs at startup and hourly, using batches of at most 10,000. Reduce `PODPOND_SPILL_CLEANUP_BATCH` for slower storage, or adjust the retention period to match the site policy. Structured incident traces, approvals and audits have separate retention and this cleaner does not delete them. When using external storage, adapt its egress policy to the private database and Redis endpoints. Check `kubectl --context <k3s-context> -n podpond-system rollout status deployment/podpond-watchdog` during acceptance.

1. Apply `namespace.yaml` and provision the storage and API Secrets. With bundled storage, apply `storage-policy.yaml` and `data-services.yaml`. Wait for both StatefulSets to become Ready.
2. Apply the `api` phase from the site overlay. It binds the observer in the existing `demo-app` and runs database migrations before starting. Wait for `podpond-api` to become Ready, then apply the `watchdog` phase. With actions enabled in the API Secret, apply the `executor` phase and wait for `podpond-action-executor`. The executor checks the approval and target version before the scoped patch. Configure the private gateway, TLS Secrets and route manifests. Fill in and apply the target-specific NetworkPolicies before opening private ingress to operators.
3. Apply the `worker` phase after provisioning its Secret and ConfigMap and confirming HTTPS connectivity on the worker listener. The process probes check the Worker itself. Verify end-to-end processing with a read-only diagnostic so a listener, certificate or credential failure is visible.
4. Register a public native OIDC client with Authorization Code and S256 PKCE, `http://127.0.0.1/callback` with a system-assigned loopback port, and access tokens carrying the API audience and `operator` or `administrator` role. Allow refresh tokens for persistent desktop sessions. Enter the private operator URL (`https://podpond.example.internal/api/v1`), issuer and client ID in the PodPond desktop settings. Sign in, then enable the local model relay and select the local provider.
5. Configure the Alertmanager receiver with `https://podpond-alerts.example.internal/api/v1/webhooks/alertmanager`, a mounted `http_config.authorization.credentials_file` for the matching bearer secret and a `tls_config.ca_file` as needed. Provide `namespace: demo-app` and workload, deployment or Pod labels when available.
6. Verify a live snapshot, an SSE update, and a read-only alert-to-Worker-to-desktop relay run. Check that worker and webhook paths return a gateway 404 via the operator hostname. Verify server-side previews, approval and audit records, and Deployment readiness with approved test changes in the demo namespace. Proposals and approval decisions record the signed-in identity.

After binding the executor Role, check these effective permissions using a cluster identity allowed to impersonate the ServiceAccount.

```bash
executor=(kubectl --context '<k3s-context>' auth can-i
  --as=system:serviceaccount:podpond-system:podpond-action-executor
  --as-group=system:serviceaccounts --as-group=system:serviceaccounts:podpond-system
  --as-group=system:authenticated)
"${executor[@]}" patch deployments.apps/order-api -n demo-app                       # yes
"${executor[@]}" patch deployments.apps/order-api --subresource=scale -n demo-app    # yes
"${executor[@]}" patch deployments.apps/redis-store --subresource=scale -n demo-app # yes
"${executor[@]}" list replicasets.apps -n demo-app                                  # yes
"${executor[@]}" patch deployments.apps/redis-store -n demo-app                      # no
"${executor[@]}" patch deployments.apps/other --subresource=scale -n demo-app       # no
"${executor[@]}" patch deployments.apps/order-api -n podpond-system                 # no
"${executor[@]}" get secrets -n demo-app                                            # no
```

Use an explicit context on deployment commands and never apply the entire directory. The `.example.yaml` files contain site-specific values. To check schemas without connecting to a cluster, run this from the repository root with kubeconform. Set the version to the target K3s Kubernetes minor.

```sh
kubeconform -strict -summary -skip Kustomization -kubernetes-version 1.35.0 \
  -schema-location default \
  -schema-location 'https://raw.githubusercontent.com/datreeio/CRDs-catalog/main/{{.Group}}/{{.ResourceKind}}_{{.ResourceAPIVersion}}.json' \
  backend/deploy
```

For a disconnected validation environment, supply the downloaded Kubernetes and Traefik schemas through local `-schema-location` paths. On the target cluster, validate the adapted namespace resources and installed CRDs with `kubectl --context <k3s-context> apply --dry-run=server` before applying them.

## Validation exercised on K3s

The disposable single-node K3s v1.35 validation used the deployed PostgreSQL and Redis StatefulSets, the control-plane and Norma images, Traefik private TLS, Prometheus, and Alertmanager. OIDC used a local identity fixture. The tests exercised:

- OIDC token validation over a private CA, isolated operator/webhook/Worker routes, and SSE replay across the gateway.
- Prometheus samples attached to a typed K3s observation, real Pod logs, and an Alertmanager alert processed by a Go/Norma Worker through the relay. Observation steps arrive over SSE while the model is still processing. Approval and rollout verification appear in the same incident trace.
- Server-side dry run, exact-proposal approval and post-change readiness for `order-api` scaling, prior image rollback and memory limit increase, plus `redis-store` recovery from zero replicas.
- Repeated rejection of one memory proposal produced one recorded decision and one linked Norma diagnostic. The replacement retained the operator instruction and generated a distinct pending YAML Diff. Both dry-run previews left the live Deployment's resource version, replicas, image and resource limits at baseline.
- Redis outage with HTTP readiness maintained and PostgreSQL dispatch continuing. The standalone Watchdog requeued a lost 120-second lease, rejected a stale heartbeat, and allowed a replacement Worker to finish the same transaction.
- The demo `order-api` Pod reached its own Redis while all nine direct TCP endpoints for the control-plane API, executor, PostgreSQL, Redis, Norma and Watchdog denied the same source. Rerun the [NetworkPolicy acceptance](PREFLIGHT.md#networkpolicy-acceptance) with the target CNI.

The packaged Windows application completed system-browser PKCE against a local identity fixture. Alertmanager delivered a new incident while the relay was offline and the incident remained queued. After sign-in, the deployed Norma Worker read real Pod data and completed two model calls through Electron while the window was hidden in the Tauri tray. The relay used WSS through Traefik with a verified private CA and a test route that excluded HTTP job claims. Device revocation removed the relay from the active devices after verification. The model provider used canned responses.

A separate read-only acceptance run used the official DeepSeek Flash endpoint with the Windows-protected local profile. Norma submitted the assigned readiness tool, Electron relayed the two model rounds over WSS, and the same incident recorded the tool call, live lab Pod observation, model summary and token usage. The test device was revoked at the end.

The K3s preflight passed all 67 checks with an authenticated heartbeat probe, including the ticket and WebSocket route checks across the three gateway hosts. The standalone Chaos Bench passed the OOM Job and Redis scale server-side dry-runs. Run the [connected acceptance checklist](PREFLIGHT.md#end-to-end-acceptance) with the target site's certificate chain, identity provider, local model profile, monitoring endpoints and designated test workloads before operational use.
