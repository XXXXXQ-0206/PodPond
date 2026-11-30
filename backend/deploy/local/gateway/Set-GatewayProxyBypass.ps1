#Requires -Version 5.1
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$internetSettings = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings'
$settings = Get-ItemProperty -LiteralPath $internetSettings
if (!$settings.ProxyEnable) { return }
if ($settings.AutoConfigURL) { throw 'Verify that the active PAC returns DIRECT for the PodPond gateway names' }

$gatewayNames = @(
    'podpond.127.0.0.1.sslip.io'
    'alerts.podpond.127.0.0.1.sslip.io'
    'login.podpond.127.0.0.1.sslip.io'
    'worker.podpond.127.0.0.1.sslip.io'
)
foreach ($gatewayName in $gatewayNames) {
    $answers = @(Resolve-DnsName -Name $gatewayName -Type A |
        Where-Object Type -eq 'A' | Select-Object -ExpandProperty IPAddress)
    if (!$answers.Count -or @($answers | Where-Object { $_ -ne '127.0.0.1' }).Count) {
        throw "$gatewayName did not resolve exclusively to IPv4 loopback"
    }
}

$existing = [string]$settings.ProxyOverride
$entries = @($existing -split ';' | ForEach-Object { $_.Trim() })
$missing = @($gatewayNames | Where-Object { $entries -notcontains $_ })
if (!$missing.Count) {
    Write-Output 'Current user already has the exact PodPond proxy bypass entries'
    return
}

$joined = $missing -join ';'
$updated = if ($existing) { $existing.TrimEnd(';') + ';' + $joined } else { $joined }
Set-ItemProperty -LiteralPath $internetSettings -Name ProxyOverride -Value $updated -Type String

if (-not ('PodPond.LocalWinInet' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

namespace PodPond {
    public static class LocalWinInet {
        [DllImport("wininet.dll", SetLastError = true)]
        public static extern bool InternetSetOption(IntPtr session, int option, IntPtr buffer, int length);
    }
}
'@
}
$notified = [PodPond.LocalWinInet]::InternetSetOption([IntPtr]::Zero, 39, [IntPtr]::Zero, 0)
$refreshed = [PodPond.LocalWinInet]::InternetSetOption([IntPtr]::Zero, 37, [IntPtr]::Zero, 0)
if (!$notified -or !$refreshed) {
    Write-Warning 'Restart any running desktop or browser process before its next connection'
}
Write-Output "Added $($missing.Count) exact loopback names to the current-user proxy bypass"
