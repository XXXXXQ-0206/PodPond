[CmdletBinding()]
param(
    [switch]$CleanState
)

$ErrorActionPreference = 'Stop'
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$DevRuntime = Join-Path $RepoRoot '.dev-runtime'
$PidsFile = Join-Path $DevRuntime 'pids.json'
$DevControlPlaneFile = Join-Path $DevRuntime 'dev-control-plane.json'

if (Test-Path -LiteralPath $PidsFile -PathType Leaf) {
    try {
        $data = Get-Content -LiteralPath $PidsFile -Raw -Encoding UTF8 | ConvertFrom-Json
        $list = @($data.processes)
        [Array]::Reverse($list)
        foreach ($entry in $list) {
            if ($entry.pid) {
                Write-Host "[dev:real:stop] Stopping $($entry.name) (PID $($entry.pid))..."
                cmd /c "taskkill /PID $($entry.pid) /T /F >nul 2>&1" | Out-Null
            }
        }
    } catch {
        Write-Warning "Failed to read $PidsFile cleanly: $_"
    }
    Remove-Item -LiteralPath $PidsFile -Force -ErrorAction SilentlyContinue
}

if (Test-Path -LiteralPath $DevControlPlaneFile -PathType Leaf) {
    Remove-Item -LiteralPath $DevControlPlaneFile -Force -ErrorAction SilentlyContinue
}

if ($CleanState) {
    Write-Host "[dev:real:stop] Removing dev containers and volumes..."
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    wsl -d podman-podpond-validation -u root -- podman rm -f podpond-dev-postgres podpond-dev-redis 2>$null | Out-Null
    wsl -d podman-podpond-validation -u root -- podman volume rm -f podpond-dev-pgdata 2>$null | Out-Null
    $ErrorActionPreference = $prevEap
    Remove-Item -LiteralPath $DevRuntime -Recurse -Force -ErrorAction SilentlyContinue
}
