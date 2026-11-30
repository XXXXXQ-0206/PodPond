[CmdletBinding()]
param(
    [ValidateSet('redis-down', 'high-traffic', 'oom', 'bad-image', 'restore', 'status')]
    [string]$Scenario = 'status',
    [string]$RuntimeDir = (Join-Path $env:LOCALAPPDATA 'PodPond/runtime'),
    [switch]$SkipImmediateWebhook
)

$ErrorActionPreference = 'Stop'
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$DevRuntime = Join-Path $RepoRoot '.dev-runtime'
$SecretsFile = Join-Path $DevRuntime 'secrets.json'
$kubeconfig = Join-Path $RuntimeDir 'kubeconfig.yaml'
$kubeArgs = @('--kubeconfig', $kubeconfig, '--context', 'podpond-local')

function Send-DevAlertWebhook {
    param([string]$Status, [string]$Fingerprint, [hashtable]$Labels)
    if (!(Test-Path -LiteralPath $SecretsFile -PathType Leaf)) {
        Write-Warning "Secrets file not found at $SecretsFile; skipping webhook push"
        return
    }
    $secrets = Get-Content -LiteralPath $SecretsFile -Raw -Encoding UTF8 | ConvertFrom-Json
    $payload = @{
        alerts = @(
            @{
                status      = $Status
                fingerprint = $Fingerprint
                labels      = $Labels
                annotations = @{ summary = "$($Labels.alertname) injected via Invoke-RealFault.ps1 ($Status)" }
                startsAt    = [DateTime]::UtcNow.ToString('o')
            }
        )
    } | ConvertTo-Json -Depth 5
    try {
        $resp = Invoke-RestMethod -Uri 'http://127.0.0.1:8000/api/v1/webhooks/alertmanager' -Method Post `
            -Headers @{ Authorization = "Bearer $($secrets.alertmanagerToken)" } `
            -ContentType 'application/json; charset=utf-8' -Body ([System.Text.Encoding]::UTF8.GetBytes($payload)) -TimeoutSec 3
        Write-Host "[fault] Webhook $Status ($($Labels.alertname)) -> $($resp | ConvertTo-Json -Compress)"
    } catch {
        Write-Warning "Control plane webhook unavailable ($Status $($Labels.alertname)): $($_.Exception.Message)"
    }
}

if ($Scenario -eq 'status') {
    Write-Host "=== K3s demo-app Workloads ==="
    kubectl @kubeArgs -n demo-app get deployments,pods -o wide
    Write-Host ""
    Write-Host "=== Local Dev Services ==="
    foreach ($ep in @(
        @{ name = 'Control Plane'; url = 'http://127.0.0.1:8000/health/ready' },
        @{ name = 'Executor'; url = 'http://127.0.0.1:8001/health/live' },
        @{ name = 'Prometheus'; url = 'http://127.0.0.1:19090/-/ready' },
        @{ name = 'Vite Web'; url = 'http://127.0.0.1:5173/' }
    )) {
        try {
            $r = Invoke-WebRequest -Uri $ep.url -UseBasicParsing -TimeoutSec 2
            Write-Host "  [UP]   $($ep.name) -> $($ep.url) ($($r.StatusCode))"
        } catch {
            Write-Host "  [DOWN] $($ep.name) -> $($ep.url)"
        }
    }
    if (Test-Path -LiteralPath $SecretsFile -PathType Leaf) {
        try {
            $secrets = Get-Content -LiteralPath $SecretsFile -Raw -Encoding UTF8 | ConvertFrom-Json
            $policy = Invoke-RestMethod -Uri 'http://127.0.0.1:8000/api/v1/policy/authorization' `
                -Headers @{ Authorization = "Bearer $($secrets.operatorToken)" } -TimeoutSec 2
            Write-Host "  [POLICY] $($policy | ConvertTo-Json -Compress)"
        } catch {}
    }
    return
}

if ($Scenario -eq 'redis-down') {
    Write-Host "[fault] Scaling real K3s demo-app/redis-store to 0 replicas..."
    kubectl @kubeArgs -n demo-app scale deployment/redis-store --replicas=0
    kubectl @kubeArgs -n demo-app wait --for=delete pod -l app=redis-store --timeout=30s 2>$null
    if (!$SkipImmediateWebhook) {
        Send-DevAlertWebhook -Status 'firing' -Fingerprint 'realdev-redis-down' -Labels @{
            alertname = 'DemoOrderRedisUnavailable'
            namespace = 'demo-app'
            workload  = 'redis-store'
            severity  = 'warning'
        }
    }
    Write-Host "[fault] redis-store is down in real K3s. Watch Console/Executor recover it!"
    return
}

if ($Scenario -eq 'high-traffic') {
    Write-Host "[fault] Sending real sustained HTTP load to demo-app/order-api /health (~18 RPS for 22s)..."
    $pyVenv = Join-Path $RepoRoot 'backend\.venv\Scripts\python.exe'
    & $pyVenv -c "
import socket, subprocess, time
from collections import deque
from concurrent.futures import ThreadPoolExecutor
import httpx

with socket.socket() as s:
    s.bind(('127.0.0.1', 0))
    port = s.getsockname()[1]

pf = subprocess.Popen(
    ['kubectl', '--kubeconfig', r'$kubeconfig', '--context', 'podpond-local', '-n', 'demo-app', 'port-forward', '--address=127.0.0.1', 'service/order-api', f'{port}:8080'],
    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL
)
try:
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        try:
            if httpx.get(f'http://127.0.0.1:{port}/livez', trust_env=False, timeout=1).status_code == 200:
                break
        except Exception:
            time.sleep(0.2)
    def hit():
        try:
            return httpx.get(f'http://127.0.0.1:{port}/health', trust_env=False, timeout=2).status_code
        except Exception:
            return 0
    ok = 0
    total = 360
    start = time.monotonic()
    with ThreadPoolExecutor(max_workers=6) as pool:
        pending = deque()
        for i in range(total):
            if len(pending) >= 6:
                if pending.popleft().result() == 200:
                    ok += 1
            time.sleep(max(0, start + i / 16.0 - time.monotonic()))
            pending.append(pool.submit(hit))
        for fut in pending:
            if fut.result() == 200:
                ok += 1
    print(f'Sustained /health burst complete: {ok}/{total} HTTP 200')
finally:
    pf.terminate()
    try:
        pf.wait(timeout=5)
    except subprocess.TimeoutExpired:
        pf.kill()
"
    if (!$SkipImmediateWebhook) {
        Send-DevAlertWebhook -Status 'firing' -Fingerprint 'realdev-high-traffic' -Labels @{
            alertname = 'DemoOrderApiHighTraffic'
            namespace = 'demo-app'
            workload  = 'order-api'
            severity  = 'warning'
        }
    }
    return
}

if ($Scenario -eq 'oom') {
    Write-Host "[fault] Patching demo-app/order-api memory limit to 12Mi to trigger real K3s OOMKilled..."
    $patchPath = [System.IO.Path]::GetTempFileName()
    try {
        $patchJson = @{
            spec = @{
                template = @{
                    spec = @{
                        containers = @(
                            @{
                                name = 'order-api'
                                resources = @{
                                    requests = @{ cpu = '20m'; memory = '12Mi' }
                                    limits   = @{ cpu = '1';   memory = '12Mi' }
                                }
                            }
                        )
                    }
                }
            }
        } | ConvertTo-Json -Depth 10 -Compress
        [System.IO.File]::WriteAllText($patchPath, $patchJson, (New-Object System.Text.UTF8Encoding($false)))
        kubectl @kubeArgs -n demo-app patch deployment/order-api --type=strategic --patch-file $patchPath
    } finally {
        Remove-Item -LiteralPath $patchPath -Force -ErrorAction SilentlyContinue
    }
    Start-Sleep -Seconds 5
    kubectl @kubeArgs -n demo-app get pods -l app=order-api -o wide
    if (!$SkipImmediateWebhook) {
        Send-DevAlertWebhook -Status 'firing' -Fingerprint 'realdev-oom' -Labels @{
            alertname = 'DemoPodOOMKilled'
            namespace = 'demo-app'
            workload  = 'order-api'
            severity  = 'critical'
        }
    }
    Write-Host "[fault] order-api patched to 12Mi in real K3s. Watch Console/Executor recover memory limit!"
    return
}

if ($Scenario -eq 'bad-image') {
    Write-Host "[fault] Updating demo-app/order-api image to mismatched docker.io/library/redis:7.4-alpine (triggers CrashLoopBackOff/StartError)..."
    kubectl @kubeArgs -n demo-app set image deployment/order-api order-api=docker.io/library/redis:7.4-alpine
    Start-Sleep -Seconds 5
    kubectl @kubeArgs -n demo-app get pods -l app=order-api -o wide
    if (!$SkipImmediateWebhook) {
        Send-DevAlertWebhook -Status 'firing' -Fingerprint 'realdev-bad-image' -Labels @{
            alertname = 'DemoOrderApiCrashLoopBackOff'
            namespace = 'demo-app'
            workload  = 'order-api'
            severity  = 'critical'
        }
    }
    Write-Host "[fault] order-api running bad image in real K3s. Watch Console/Executor roll back image!"
    return
}

if ($Scenario -eq 'restore') {
    Write-Host "[fault] Restoring demo-app/redis-store=1 and order-api=1 (image + resources) in real K3s..."
    $currentOrder = (kubectl @kubeArgs -n demo-app get deployment/order-api -o json | ConvertFrom-Json)
    $orderContainer = $currentOrder.spec.template.spec.containers | Where-Object { $_.name -eq 'order-api' } | Select-Object -First 1
    if ($orderContainer -and $orderContainer.image -ne 'docker.io/library/python:3.12-slim') {
        kubectl @kubeArgs -n demo-app set image deployment/order-api order-api=docker.io/library/python:3.12-slim
    }
    if ($orderContainer -and (
        $orderContainer.resources.limits.memory -ne '128Mi' -or
        $orderContainer.resources.requests.memory -ne '32Mi'
    )) {
        $restorePatchPath = [System.IO.Path]::GetTempFileName()
        try {
            $restoreJson = @{
                spec = @{
                    template = @{
                        spec = @{
                            containers = @(
                                @{
                                    name = 'order-api'
                                    resources = @{
                                        requests = @{ cpu = '20m'; memory = '32Mi' }
                                        limits   = @{ cpu = '1';   memory = '128Mi' }
                                    }
                                }
                            )
                        }
                    }
                }
            } | ConvertTo-Json -Depth 10 -Compress
            [System.IO.File]::WriteAllText($restorePatchPath, $restoreJson, (New-Object System.Text.UTF8Encoding($false)))
            kubectl @kubeArgs -n demo-app patch deployment/order-api --type=strategic --patch-file $restorePatchPath
        } finally {
            Remove-Item -LiteralPath $restorePatchPath -Force -ErrorAction SilentlyContinue
        }
    }
    kubectl @kubeArgs -n demo-app scale deployment/redis-store --replicas=1
    kubectl @kubeArgs -n demo-app scale deployment/order-api --replicas=1
    kubectl @kubeArgs -n demo-app rollout status deployment/redis-store --timeout=90s
    kubectl @kubeArgs -n demo-app rollout status deployment/order-api --timeout=90s
    if (!$SkipImmediateWebhook) {
        Send-DevAlertWebhook -Status 'resolved' -Fingerprint 'realdev-redis-down' -Labels @{
            alertname = 'DemoOrderRedisUnavailable'
            namespace = 'demo-app'
            workload  = 'redis-store'
            severity  = 'warning'
        }
        Send-DevAlertWebhook -Status 'resolved' -Fingerprint 'realdev-high-traffic' -Labels @{
            alertname  = 'DemoOrderApiHighTraffic'
            namespace  = 'demo-app'
            workload   = 'order-api'
            severity   = 'warning'
        }
        Send-DevAlertWebhook -Status 'resolved' -Fingerprint 'realdev-oom' -Labels @{
            alertname = 'DemoPodOOMKilled'
            namespace = 'demo-app'
            workload  = 'order-api'
            severity  = 'critical'
        }
        Send-DevAlertWebhook -Status 'resolved' -Fingerprint 'realdev-bad-image' -Labels @{
            alertname = 'DemoOrderApiCrashLoopBackOff'
            namespace = 'demo-app'
            workload  = 'order-api'
            severity  = 'critical'
        }
    }
    Write-Host "[fault] Restored demo-app workloads."
}
