# PodPond on this Windows machine

The persistent K3s instance is the `podpond-local` Podman container. It runs in the existing `podman-podpond-validation` WSL distribution and uses its own named data volumes. The older validation cluster is a separate container. The Kubernetes API and Windows HTTPS forward listen on `127.0.0.1` ports 26443 and 28443. The Worker gateway is ClusterIP-only.

## Start and verify

Run from the repository root in PowerShell 7. The startup script reuses the existing cluster, data volumes and gateway.

```powershell
./backend/deploy/local/Start-LocalPodPond.ps1 -OpenDesktop
python backend/deploy/local/verify.py
```

The selected cluster context is `podpond-local`. Its kubeconfig is at `%LOCALAPPDATA%/PodPond/runtime/kubeconfig.yaml`. The commands below inspect the deployed state with that explicit context.

```powershell
$localKubeconfig = Join-Path $env:LOCALAPPDATA 'PodPond/runtime/kubeconfig.yaml'
kubectl --kubeconfig $localKubeconfig --context podpond-local get nodes
kubectl --kubeconfig $localKubeconfig --context podpond-local -n podpond-system get pods,pvc
```

The desktop is configured for the operator endpoint `https://podpond.127.0.0.1.sslip.io:28443/api/v1`, issuer `https://login.podpond.127.0.0.1.sslip.io:28443/realms/podpond` and public client `podpond-desktop`. Sign in as `podpond-operator` if the existing session expires. The locally generated password is in `%LOCALAPPDATA%/PodPond/runtime/credentials/oidc-operator-password`. The gateway CA is installed for the current Windows user. Only the PodPond loopback hostnames are excluded from the existing Windows proxy. The desktop uses the Windows-protected local DeepSeek profile.

## Deployment layout

- `bootstrap.py foundation` creates the namespaces, generates local credentials if absent and applies the persistent PostgreSQL and Redis services. Keep the generated files with the instance so a rerun uses the same credentials.
- [Gateway](gateway/) contains the private Traefik, certificate, DNS and Windows forwarding setup. The API uses verified TLS to Keycloak. Worker and Alertmanager have their own private routes.
- [Keycloak](oidc/README.md) uses a separate PostgreSQL database and role. The realm enables S256 PKCE and operator-scoped access.
- [Demo workloads](demo/) and [monitoring](monitoring/) provide `demo-app/order-api`, `redis-store`, Prometheus, Alertmanager and kube-state-metrics.
- `bootstrap.py platform` applies the generated trust and credentials, network policies and the [local Kustomize overlay](../../deploy-local/kustomization.yaml). Its two PodPond images are loaded into the local containerd from WSL with `import-images.sh`.

This is a single-node local deployment. The [site deployment guide](../README.md) covers operating a separate K3s environment with its own registry and identity provider.

## Acceptance

The installed instance passed 67 deployment preflight checks with a real Keycloak operator session. The packaged Windows desktop resumed the encrypted session, streamed live events, and processed a real Norma diagnosis via official DeepSeek Flash while hidden in the Tauri tray. A Prometheus alert was delivered through Alertmanager and persisted in the console. A server-side dry-run left the demo Deployment unchanged. An approval in the packaged desktop scaled it to two Ready replicas and recorded the health verification. The acceptance run restored one replica.
