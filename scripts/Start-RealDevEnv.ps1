[CmdletBinding()]
param(
    [string]$RuntimeDir = (Join-Path $env:LOCALAPPDATA 'PodPond/runtime'),
    [switch]$NoElectron,
    [switch]$SkipBuild,
    [switch]$Hold
)

$ErrorActionPreference = 'Continue'
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$DevRuntime = Join-Path $RepoRoot '.dev-runtime'
$LogsDir = Join-Path $DevRuntime 'logs'
$EnvDir = Join-Path $DevRuntime 'env'
$BinDir = Join-Path $DevRuntime 'bin'
$SecretsFile = Join-Path $DevRuntime 'secrets.json'
$DevControlPlaneFile = Join-Path $DevRuntime 'dev-control-plane.json'
$PidsFile = Join-Path $DevRuntime 'pids.json'

function New-HexSecret {
    param([int]$Bytes = 24)
    $buf = New-Object byte[] $Bytes
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($buf) } finally { $rng.Dispose() }
    return ([System.BitConverter]::ToString($buf) -replace '-', '').ToLowerInvariant()
}

function Test-TcpPort {
    param([string]$HostName = '127.0.0.1', [int]$Port)
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $iar = $client.BeginConnect($HostName, $Port, $null, $null)
        if ($iar.AsyncWaitHandle.WaitOne(400)) {
            $client.EndConnect($iar)
            return $true
        }
        return $false
    } catch {
        return $false
    } finally {
        $client.Dispose()
    }
}

function Wait-HttpReady {
    param([string]$Url, [int]$TimeoutSeconds = 40)
    $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
    while ([DateTime]::UtcNow -lt $deadline) {
        try {
            $resp = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 2 -ErrorAction SilentlyContinue
            if ($resp -and $resp.StatusCode -ge 200 -and $resp.StatusCode -lt 400) { return }
        } catch {}
        Start-Sleep -Milliseconds 350
    }
    throw "Timed out waiting for $Url"
}

function Start-IsolatedService {
    param(
        [string]$Name,
        [hashtable]$EnvMap,
        [string]$WorkingDirectory,
        [string[]]$CommandArgs
    )
    $envJson = Join-Path $EnvDir "$Name.json"
    $logPath = Join-Path $LogsDir "$Name.log"
    [System.IO.File]::WriteAllText($envJson, ($EnvMap | ConvertTo-Json -Depth 5), (New-Object System.Text.UTF8Encoding($false)))
    if (Test-Path -LiteralPath $logPath) { Remove-Item -LiteralPath $logPath -Force }
    $launcher = Join-Path $RepoRoot 'scripts\launch_isolated.py'
    $pyExe = Join-Path $RepoRoot 'backend\.venv\Scripts\python.exe'
    $allArgs = @($launcher, $envJson, $logPath, $WorkingDirectory) + $CommandArgs
    $pidOutput = & $pyExe @allArgs
    if ($LASTEXITCODE -ne 0) { throw "Failed to start $Name" }
    $servicePid = [int](($pidOutput | Select-Object -Last 1).ToString().Trim())
    Write-Host "[dev:real] Started $Name (PID $servicePid)"
    return @{ name = $Name; pid = $servicePid; log = $logPath }
}

Write-Host "[dev:real] Cleaning any previous dev-runtime processes..."
& (Join-Path $PSScriptRoot 'Stop-RealDevEnv.ps1')

New-Item -ItemType Directory -Force -Path $DevRuntime, $LogsDir, $EnvDir, $BinDir | Out-Null
$processes = @()

$kubeconfig = Join-Path $RuntimeDir 'kubeconfig.yaml'
if (!(Test-Path -LiteralPath $kubeconfig -PathType Leaf)) {
    throw "Local PodPond kubeconfig is missing at $kubeconfig. Run backend/deploy/local provisioning first."
}

Write-Host "[dev:real] Ensuring local K3s cluster (podpond-local) is Ready..."
$processes += Start-IsolatedService -Name 'wsl-keepalive' -EnvMap @{} -WorkingDirectory $RepoRoot `
    -CommandArgs @('wsl', '-d', 'podman-podpond-validation', '-u', 'root', '--exec', 'tail', '-f', '/dev/null')
$kubeArgs = @('--kubeconfig', $kubeconfig, '--context', 'podpond-local')
$nodeName = kubectl @kubeArgs --request-timeout=4s get nodes -o 'jsonpath={.items[*].metadata.name}' 2>$null
if ($LASTEXITCODE -ne 0 -or $nodeName -ne 'podpond-local') {
    wsl -d podman-podpond-validation -u root -- podman start podpond-local | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Failed to start podpond-local K3s container in WSL" }
    $k3sDeadline = (Get-Date).AddSeconds(60)
    while ((Get-Date) -lt $k3sDeadline) {
        $null = kubectl @kubeArgs --request-timeout=3s get nodes 2>$null
        if ($LASTEXITCODE -eq 0) { break }
        Start-Sleep -Seconds 2
    }
    kubectl @kubeArgs wait --for=condition=Ready node/podpond-local --timeout=120s | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "podpond-local K3s node did not become Ready" }
}
kubectl @kubeArgs -n demo-app get deploy order-api redis-store | Out-Null
if ($LASTEXITCODE -ne 0) { throw "demo-app workloads not found on podpond-local" }

if (Test-Path -LiteralPath $SecretsFile -PathType Leaf) {
    $secrets = Get-Content -LiteralPath $SecretsFile -Raw -Encoding UTF8 | ConvertFrom-Json
} else {
    $secrets = [PSCustomObject]@{
        postgresPassword  = New-HexSecret 20
        redisPassword     = New-HexSecret 20
        operatorToken     = New-HexSecret 24
        workerToken       = New-HexSecret 24
        modelRelayToken   = New-HexSecret 24
        executorToken     = New-HexSecret 24
        alertmanagerToken = New-HexSecret 24
    }
    [System.IO.File]::WriteAllText($SecretsFile, ($secrets | ConvertTo-Json -Depth 4), (New-Object System.Text.UTF8Encoding($false)))
}

Write-Host "[dev:real] Ensuring isolated dev Postgres 17 (127.0.0.1:15432) and Redis 7.4 (127.0.0.1:16379)..."
$pgPassword = $secrets.postgresPassword
$redisPassword = $secrets.redisPassword

$existingContainers = @()
$prevEap = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
try {
    $rawContainers = wsl -d podman-podpond-validation -u root -- podman ps -a --format "{{.Names}}" 2>$null
    if ($LASTEXITCODE -ne 0) { throw "Failed to query WSL podman containers" }
    $existingContainers = @($rawContainers)
    if ($existingContainers -notcontains 'podpond-dev-postgres') {
        wsl -d podman-podpond-validation -u root -- podman run -d --name podpond-dev-postgres `
            -e POSTGRES_USER=podpond -e "POSTGRES_PASSWORD=$pgPassword" -e POSTGRES_DB=podpond_dev `
            -p 127.0.0.1:15432:5432 -v podpond-dev-pgdata:/var/lib/postgresql/data docker.io/library/postgres:17-alpine 2>$null | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "Failed to create podpond-dev-postgres" }
    } else {
        wsl -d podman-podpond-validation -u root -- podman start podpond-dev-postgres 2>$null | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "Failed to start podpond-dev-postgres" }
    }

    if ($existingContainers -notcontains 'podpond-dev-redis') {
        wsl -d podman-podpond-validation -u root -- podman run -d --name podpond-dev-redis `
            -p 127.0.0.1:16379:6379 docker.io/library/redis:7.4-alpine `
            redis-server --requirepass $redisPassword --save "" --appendonly no 2>$null | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "Failed to create podpond-dev-redis" }
    } else {
        wsl -d podman-podpond-validation -u root -- podman start podpond-dev-redis 2>$null | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "Failed to start podpond-dev-redis" }
    }
} finally {
    $ErrorActionPreference = $prevEap
}

$dbDeadline = [DateTime]::UtcNow.AddSeconds(30)
while ([DateTime]::UtcNow -lt $dbDeadline) {
    $prevPollEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    $null = wsl -d podman-podpond-validation -u root -- podman exec podpond-dev-postgres pg_isready -U podpond -d podpond_dev 2>$null
    $pgOk = ($LASTEXITCODE -eq 0)
    $rdReady = wsl -d podman-podpond-validation -u root -- podman exec podpond-dev-redis redis-cli -a $redisPassword ping 2>$null
    $rdOk = ($LASTEXITCODE -eq 0 -and ($rdReady -match 'PONG'))
    $ErrorActionPreference = $prevPollEap
    if ($pgOk -and $rdOk -and (Test-TcpPort -Port 15432) -and (Test-TcpPort -Port 16379)) { break }
    Start-Sleep -Milliseconds 500
}
if (!(Test-TcpPort -Port 15432) -or !(Test-TcpPort -Port 16379)) {
    throw "Dev Postgres (15432) or Redis (16379) is not reachable on 127.0.0.1"
}

$databaseUrl = "postgresql+asyncpg://podpond:${pgPassword}@127.0.0.1:15432/podpond_dev"
$redisUrl = "redis://:${redisPassword}@127.0.0.1:16379/0"

Write-Host "[dev:real] Running Alembic migrations on dev PostgreSQL..."
$prevDbEnv = $env:PODPOND_DATABASE_URL
$env:PODPOND_DATABASE_URL = $databaseUrl
Push-Location (Join-Path $RepoRoot 'backend')
try {
    & (Join-Path $RepoRoot 'backend\.venv\Scripts\alembic.exe') upgrade head
    if ($LASTEXITCODE -ne 0) { throw "Alembic upgrade head failed" }
} finally {
    Pop-Location
    if ($null -eq $prevDbEnv) { Remove-Item Env:PODPOND_DATABASE_URL -ErrorAction SilentlyContinue } else { $env:PODPOND_DATABASE_URL = $prevDbEnv }
}

$workerExe = Join-Path $BinDir 'podpond-worker.exe'
if (!$SkipBuild -or !(Test-Path -LiteralPath $workerExe -PathType Leaf)) {
    Write-Host "[dev:real] Building latest Go Norma Worker..."
    Push-Location (Join-Path $RepoRoot 'backend\worker-go')
    try {
        go build -o $workerExe ./cmd/worker
        if ($LASTEXITCODE -ne 0) { throw "go build podpond-worker failed" }
    } finally {
        Pop-Location
    }
    Write-Host "[dev:real] Compiling Electron main/preload and Tauri tray sidecar..."
    $cargoBin = Join-Path $env:USERPROFILE '.cargo\bin'
    if (Test-Path -LiteralPath $cargoBin) { $env:PATH = "$cargoBin;$env:PATH" }
    Push-Location $RepoRoot
    try {
        npm run desktop:compile
        if ($LASTEXITCODE -ne 0) { throw "npm run desktop:compile failed" }
        npm run tray:build
        if ($LASTEXITCODE -ne 0) { throw "npm run tray:build failed" }
    } finally {
        Pop-Location
    }
}

[System.IO.File]::WriteAllText(
    $DevControlPlaneFile,
    (@{ apiOrigin = 'http://127.0.0.1:8000'; operatorToken = $secrets.operatorToken } | ConvertTo-Json -Depth 3),
    (New-Object System.Text.UTF8Encoding($false))
)

$pyVenv = Join-Path $RepoRoot 'backend\.venv\Scripts\python.exe'
$backendDir = Join-Path $RepoRoot 'backend'

$processes += Start-IsolatedService -Name 'kubectl-prom-forward' -EnvMap @{} -WorkingDirectory $RepoRoot `
    -CommandArgs @('kubectl', '--kubeconfig', $kubeconfig, '--context', 'podpond-local', '-n', 'monitoring', 'port-forward', '--address', '127.0.0.1', 'svc/podpond-prometheus', '19090:9090')

$processes += Start-IsolatedService -Name 'podpond-executor' -EnvMap @{
    PODPOND_ENVIRONMENT           = 'development'
    PODPOND_EXECUTOR_CLUSTER_MODE = 'kubeconfig'
    PODPOND_KUBECONFIG_PATH       = $kubeconfig
    PODPOND_KUBECONFIG_CONTEXT    = 'podpond-local'
    PODPOND_DATABASE_URL          = $databaseUrl
    PODPOND_REDIS_URL             = $redisUrl
    PODPOND_EXECUTOR_SHARED_TOKEN = $secrets.executorToken
} -WorkingDirectory $backendDir -CommandArgs @($pyVenv, '-m', 'uvicorn', 'app.executor:app', '--host', '127.0.0.1', '--port', '8001', '--reload', '--timeout-graceful-shutdown', '2')

$processes += Start-IsolatedService -Name 'podpond-api' -EnvMap @{
    PODPOND_ENVIRONMENT           = 'development'
    PODPOND_CLUSTER_MODE          = 'kubeconfig'
    PODPOND_KUBECONFIG_PATH       = $kubeconfig
    PODPOND_KUBECONFIG_CONTEXT    = 'podpond-local'
    PODPOND_PROMETHEUS_URL        = 'http://127.0.0.1:19090'
    PODPOND_EMBEDDED_WATCHDOG     = 'true'
    PODPOND_DATABASE_URL          = $databaseUrl
    PODPOND_REDIS_URL             = $redisUrl
    PODPOND_DEV_OPERATOR_TOKEN    = $secrets.operatorToken
    PODPOND_WORKER_TOKEN          = $secrets.workerToken
    PODPOND_MODEL_RELAY_TOKEN     = $secrets.modelRelayToken
    PODPOND_EXECUTOR_PREVIEW_URL  = 'http://127.0.0.1:8001'
    PODPOND_EXECUTOR_SHARED_TOKEN = $secrets.executorToken
    PODPOND_ALERTMANAGER_TOKEN    = $secrets.alertmanagerToken
} -WorkingDirectory $backendDir -CommandArgs @($pyVenv, '-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', '8000', '--reload', '--timeout-graceful-shutdown', '2')

Write-Host "[dev:real] Waiting for Action Executor (8001) and Control Plane API (8000)..."
Wait-HttpReady -Url 'http://127.0.0.1:8001/health/live' -TimeoutSeconds 45
Wait-HttpReady -Url 'http://127.0.0.1:8000/health/ready' -TimeoutSeconds 45

$processes += Start-IsolatedService -Name 'podpond-worker' -EnvMap @{
    PODPOND_CONTROL_API_URL   = 'http://127.0.0.1:8000'
    PODPOND_WORKER_TOKEN      = $secrets.workerToken
    PODPOND_MODEL_RELAY_URL   = 'http://127.0.0.1:8000/api/v1/relay/v1'
    PODPOND_MODEL_RELAY_TOKEN = $secrets.modelRelayToken
} -WorkingDirectory $RepoRoot -CommandArgs @($workerExe)

$processes += Start-IsolatedService -Name 'prom-webhook-bridge' -EnvMap @{
    PODPOND_PROMETHEUS_URL     = 'http://127.0.0.1:19090'
    PODPOND_WEBHOOK_URL        = 'http://127.0.0.1:8000/api/v1/webhooks/alertmanager'
    PODPOND_ALERTMANAGER_TOKEN = $secrets.alertmanagerToken
} -WorkingDirectory $RepoRoot -CommandArgs @($pyVenv, (Join-Path $RepoRoot 'scripts\prom_webhook_bridge.py'))

$nodeExe = (Get-Command node -ErrorAction Stop).Source
$viteJs = Join-Path $RepoRoot 'node_modules\vite\bin\vite.js'
$processes += Start-IsolatedService -Name 'vite-dev' -EnvMap @{} -WorkingDirectory $RepoRoot `
    -CommandArgs @($nodeExe, $viteJs, '--host', '127.0.0.1')

Write-Host "[dev:real] Waiting for Vite Dev Server (http://127.0.0.1:5173)..."
Wait-HttpReady -Url 'http://127.0.0.1:5173' -TimeoutSeconds 30

if (!$NoElectron) {
    $electronCli = Join-Path $RepoRoot 'node_modules\electron\cli.js'
    $cargoBin = Join-Path $env:USERPROFILE '.cargo\bin'
    $pathVal = if (Test-Path -LiteralPath $cargoBin) { "$cargoBin;$env:PATH" } else { $env:PATH }
    $processes += Start-IsolatedService -Name 'electron-dev' -EnvMap @{
        PATH                       = $pathVal
        PODPOND_DEV_API_URL        = 'http://127.0.0.1:8000/api/v1'
        PODPOND_DEV_OPERATOR_TOKEN = $secrets.operatorToken
        PODPOND_DEV_RELAY_FILE     = (Join-Path $DevRuntime 'dev-relay-device.json')
    } -WorkingDirectory $RepoRoot -CommandArgs @($nodeExe, $electronCli, (Join-Path $RepoRoot 'dist-electron\main.cjs'), '--dev')
}

[System.IO.File]::WriteAllText(
    $PidsFile,
    (@{ startedAt = [DateTime]::UtcNow.ToString('o'); processes = $processes } | ConvertTo-Json -Depth 4),
    (New-Object System.Text.UTF8Encoding($false))
)

Write-Host ""
Write-Host "[dev:real] Real local development stack is UP!"
Write-Host "  Browser Console : http://127.0.0.1:5173"
Write-Host "  Control API     : http://127.0.0.1:8000/api/v1 (hot-reload)"
Write-Host "  Action Executor : http://127.0.0.1:8001 (hot-reload, kubeconfig -> podpond-local)"
Write-Host "  Prometheus      : http://127.0.0.1:19090"
Write-Host "  Dev Postgres 17 : 127.0.0.1:15432/podpond_dev"
Write-Host "  Dev Redis 7.4   : 127.0.0.1:16379"
Write-Host "  Logs Directory  : $LogsDir"
Write-Host "  Fault Injector  : powershell -NoProfile -ExecutionPolicy Bypass -File scripts/Invoke-RealFault.ps1 -Scenario redis-down"
Write-Host "  Stop Stack      : npm run dev:real:stop"

if ($Hold) {
    Write-Host "[dev:real] Holding stack alive in daemon mode..."
    try {
        while ($true) {
            Start-Sleep -Seconds 5
        }
    } finally {
        & (Join-Path $PSScriptRoot 'Stop-RealDevEnv.ps1')
    }
}
