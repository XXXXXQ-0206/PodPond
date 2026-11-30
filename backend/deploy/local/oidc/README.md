# Local PodPond identity

Keycloak runs in `podpond-system` with an independent role and database on the bundled PostgreSQL service. The issuer is `https://login.podpond.127.0.0.1.sslip.io:28443/realms/podpond`. The desktop uses the public client `podpond-desktop`. The API validates RS256 tokens with audience `podpond-api` and the top-level `roles` claim.

The desktop starts its callback on a dynamic port at `127.0.0.1`. Keycloak matches the registered loopback address and `/callback` path while allowing the dynamic port. Authorization Code with S256 PKCE is required. Password grants, service accounts and implicit grants are disabled for the desktop client.

After PostgreSQL is Ready, run from the repository root. The password files must be outside the repository and accessible only to the installing user. Do not reuse the database password as the operator password.

```powershell
$runtime = Join-Path $env:LOCALAPPDATA 'PodPond/runtime'
$podKube = Join-Path $runtime 'kubeconfig.yaml'
python backend/deploy/local/oidc/prepare.py --kubeconfig $podKube --context podpond-local `
  --database-password-file (Join-Path $runtime 'credentials/oidc-db-password') `
  --operator-password-file (Join-Path $runtime 'credentials/oidc-operator-password')
kubectl --kubeconfig $podKube --context podpond-local apply --server-side -f backend/deploy/local/oidc/keycloak.yaml
kubectl --kubeconfig $podKube --context podpond-local -n podpond-system rollout status deployment/podpond-oidc
```

The initial username is `podpond-operator`. The realm seed contains a salted PBKDF2 password digest and Keycloak imports it only when creating the realm. Subsequent preparation runs preserve existing realm users. Keycloak stores signing keys and sessions in PostgreSQL. Its gateway exposes the PodPond realm and login assets. Its administration and management endpoints stay on the cluster side.

After the TLS route and control plane are Ready, check the actual authorization flow. The application must verify the same issuer and trust the public gateway CA.

```powershell
python backend/deploy/local/oidc/verify.py --ca-bundle (Join-Path $runtime 'gateway/ca.pem') `
  --operator-password-file (Join-Path $runtime 'credentials/oidc-operator-password') `
  --check-api
```
