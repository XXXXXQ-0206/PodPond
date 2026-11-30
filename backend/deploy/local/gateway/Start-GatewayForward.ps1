#Requires -Version 5.1
[CmdletBinding()]
param([string]$RuntimeDir = (Join-Path $env:LOCALAPPDATA 'PodPond/runtime'))

$ErrorActionPreference = 'Stop'
$kubectl = (Get-Command kubectl -CommandType Application).Source
$kubeArgs = @('--kubeconfig', (Join-Path $RuntimeDir 'kubeconfig.yaml'), '--context', 'podpond-local')
$nodes = & $kubectl @kubeArgs get nodes -o 'jsonpath={.items[*].metadata.name}'
if ($LASTEXITCODE -ne 0 -or $nodes -ne 'podpond-local') { throw 'Expected the dedicated podpond-local K3s node' }

$gatewayDir = Join-Path $RuntimeDir 'gateway'
New-Item -ItemType Directory -Path $gatewayDir -Force | Out-Null
$outLog = Join-Path $gatewayDir 'forward.out.log'
$errorLog = Join-Path $gatewayDir 'forward.err.log'
$ports = @(Get-NetTCPConnection -LocalPort 28443 -State Listen -ErrorAction SilentlyContinue)
if ($ports.Count) {
    $ownerPid = $ports[0].OwningProcess
    $existing = Get-CimInstance Win32_Process -Filter "ProcessId = $ownerPid"
    if ($ports.Count -ne 1 -or $ports[0].LocalAddress -ne '127.0.0.1' -or
        $existing.ExecutablePath -ne $kubectl -or $existing.CommandLine -notlike '*podpond-local*' -or
        $existing.CommandLine -notlike '*svc/podpond-private-traefik*') {
        throw 'Port 28443 is used by another listener'
    }
    Write-Output "PodPond gateway already forwarded on 127.0.0.1:28443 (PID $ownerPid)"
    return
}

$forwardArgs = @('--kubeconfig', ('"' + $kubeArgs[1] + '"'), '--context', 'podpond-local',
    '-n', 'kube-system', 'port-forward', '--address', '127.0.0.1', 'svc/podpond-private-traefik', '28443:28443')
$processOptions = @{
    FilePath = $kubectl
    ArgumentList = $forwardArgs
    WindowStyle = 'Hidden'
    PassThru = $true
    RedirectStandardOutput = $outLog
    RedirectStandardError = $errorLog
}
$process = Start-Process @processOptions
$deadline = [DateTime]::UtcNow.AddSeconds(20)
do {
    if ($process.HasExited) { throw "Gateway forward exited. See $errorLog" }
    $listener = Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort 28443 -State Listen -ErrorAction SilentlyContinue
    if ($listener -and $listener.OwningProcess -eq $process.Id) {
        Write-Output "PodPond gateway forwarded on 127.0.0.1:28443 (PID $($process.Id))"
        return
    }
    Start-Sleep -Milliseconds 200
} while ([DateTime]::UtcNow -lt $deadline)
Stop-Process -Id $process.Id -ErrorAction SilentlyContinue
throw "Gateway forward did not listen. See $errorLog"
