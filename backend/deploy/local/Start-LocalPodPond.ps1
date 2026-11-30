#Requires -Version 5.1
[CmdletBinding()]
param(
    [string]$RuntimeDir = (Join-Path $env:LOCALAPPDATA 'PodPond/runtime'),
    [switch]$OpenDesktop
)

$ErrorActionPreference = 'Stop'
$kubeconfig = Join-Path $RuntimeDir 'kubeconfig.yaml'
if (!(Test-Path -LiteralPath $kubeconfig -PathType Leaf)) {
    throw "Local PodPond kubeconfig is missing at $kubeconfig"
}

$kubeArgs = @('--kubeconfig', $kubeconfig, '--context', 'podpond-local')
$nodeName = kubectl @kubeArgs --request-timeout=4s get nodes -o 'jsonpath={.items[*].metadata.name}' 2>$null
if ($LASTEXITCODE -ne 0) {
    wsl -d podman-podpond-validation -u root -- podman start podpond-local
    if ($LASTEXITCODE -ne 0) { throw 'Could not start the local K3s container' }
    $deadline = [DateTime]::UtcNow.AddSeconds(45)
    do {
        $nodeName = kubectl @kubeArgs --request-timeout=3s get nodes -o 'jsonpath={.items[*].metadata.name}' 2>$null
        if ($LASTEXITCODE -eq 0) { break }
        Start-Sleep -Seconds 1
    } while ([DateTime]::UtcNow -lt $deadline)
}
if ($nodeName -ne 'podpond-local') { throw 'Expected the dedicated podpond-local K3s node' }

kubectl @kubeArgs wait --for=condition=Ready node/podpond-local --timeout=120s
if ($LASTEXITCODE -ne 0) { throw 'The local K3s node did not become Ready' }
kubectl @kubeArgs -n kube-system rollout status deployment/podpond-private-traefik --timeout=120s
if ($LASTEXITCODE -ne 0) { throw 'The local HTTPS gateway did not become Ready' }
& (Join-Path $PSScriptRoot 'gateway/Start-GatewayForward.ps1') -RuntimeDir $RuntimeDir

if ($OpenDesktop) {
    $desktop = Join-Path $PSScriptRoot '../../../release/podpond/win-unpacked/PodPond.exe'
    Start-Process -FilePath (Resolve-Path -LiteralPath $desktop)
}
