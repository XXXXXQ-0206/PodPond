#Requires -Version 5.1
[CmdletBinding()]
param(
    [string]$RuntimeDir = (Join-Path $env:LOCALAPPDATA 'PodPond/runtime'),
    [string]$Helm = 'helm',
    [string]$Chart = 'traefik',
    [switch]$TrustCurrentUser
)

$ErrorActionPreference = 'Stop'
$gatewayDir = Join-Path $RuntimeDir 'gateway'
$kubeArgs = @('--kubeconfig', (Join-Path $RuntimeDir 'kubeconfig.yaml'), '--context', 'podpond-local')
$kubectl = (Get-Command kubectl -CommandType Application).Source
$helmExe = (Get-Command $Helm -CommandType Application).Source
$openssl = (Get-Command openssl -CommandType Application).Source
$canonical = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path

function Invoke-Kube([string[]]$Arguments) {
    & $kubectl @kubeArgs @Arguments
    if ($LASTEXITCODE -ne 0) { throw "kubectl $($Arguments[0]) failed" }
}

function Apply-Document([string]$Document) {
    $Document | & $kubectl @kubeArgs apply --server-side --field-manager=podpond-local-gateway -f -
    if ($LASTEXITCODE -ne 0) { throw 'Gateway manifest apply failed' }
}

function Invoke-OpenSsl([string[]]$Arguments) {
    & $openssl @Arguments
    if ($LASTEXITCODE -ne 0) { throw "OpenSSL $($Arguments[0]) failed" }
}

$nodes = Invoke-Kube @('get', 'nodes', '-o', 'jsonpath={.items[*].metadata.name}')
if ($nodes -ne 'podpond-local') { throw 'Expected the dedicated podpond-local K3s node' }
New-Item -ItemType Directory -Path $gatewayDir -Force | Out-Null
$ca = Join-Path $gatewayDir 'ca.pem'
$caKey = Join-Path $gatewayDir 'ca.key'
$leaf = Join-Path $gatewayDir 'gateway.pem'
$leafKey = Join-Path $gatewayDir 'gateway.key'
$certificateRequest = Join-Path $gatewayDir 'gateway.csr'
$names = [ordered]@{
    'podpond-operator-tls' = 'podpond.127.0.0.1.sslip.io'
    'podpond-alertmanager-tls' = 'alerts.podpond.127.0.0.1.sslip.io'
    'podpond-login-tls' = 'login.podpond.127.0.0.1.sslip.io'
    'podpond-worker-tls' = 'worker.podpond.127.0.0.1.sslip.io'
}

if (!(Test-Path -LiteralPath $ca) -and !(Test-Path -LiteralPath $caKey)) {
    $constraint = 'nameConstraints=critical,permitted;DNS:' + $names['podpond-operator-tls']
    Invoke-OpenSsl @('req', '-x509', '-newkey', 'rsa:3072', '-nodes', '-sha256', '-days', '1095',
        '-subj', '/CN=PodPond Local Gateway CA', '-keyout', $caKey, '-out', $ca,
        '-addext', 'basicConstraints=critical,CA:TRUE,pathlen:0',
        '-addext', 'keyUsage=critical,keyCertSign,cRLSign',
        '-addext', 'subjectKeyIdentifier=hash', '-addext', $constraint)
}
if (!(Test-Path -LiteralPath $ca) -or !(Test-Path -LiteralPath $caKey)) {
    throw 'Incomplete local gateway CA files'
}

if (!(Test-Path -LiteralPath $leaf) -or !(Test-Path -LiteralPath $leafKey)) {
    $extensionFile = Join-Path $gatewayDir 'leaf-extensions.cnf'
    @(
        'basicConstraints=critical,CA:FALSE'
        'keyUsage=critical,digitalSignature,keyEncipherment'
        'extendedKeyUsage=serverAuth'
        'subjectKeyIdentifier=hash'
        'authorityKeyIdentifier=keyid,issuer'
        ('subjectAltName=' + (($names.Values | ForEach-Object { 'DNS:' + $_ }) -join ','))
    ) | Set-Content -LiteralPath $extensionFile -Encoding ascii
    Invoke-OpenSsl @('req', '-new', '-newkey', 'rsa:2048', '-nodes', '-sha256',
        '-subj', ('/CN=' + $names['podpond-operator-tls']), '-keyout', $leafKey, '-out', $certificateRequest)
    Invoke-OpenSsl @('x509', '-req', '-in', $certificateRequest, '-CA', $ca, '-CAkey', $caKey,
        '-CAcreateserial', '-sha256', '-days', '365', '-extfile', $extensionFile, '-out', $leaf)
}
foreach ($gatewayName in $names.Values) {
    Invoke-OpenSsl @('verify', '-CAfile', $ca, '-verify_hostname', $gatewayName, $leaf) | Out-Null
}

$commonHelmArgs = @('upgrade', '--install', 'podpond-private', $Chart, '--namespace', 'kube-system',
    '--kubeconfig', $kubeArgs[1], '--kube-context', 'podpond-local',
    '--values', (Join-Path $PSScriptRoot 'values.yaml'), '--wait', '--timeout', '240s')
if ($Chart -eq 'traefik') {
    $commonHelmArgs += @('--repo', 'https://traefik.github.io/charts', '--version', '37.4.0')
}
& $helmExe @commonHelmArgs
if ($LASTEXITCODE -ne 0) { throw 'Installing the PodPond private Traefik release failed' }

foreach ($secretName in $names.Keys) {
    $secretSpec = Invoke-Kube @('-n', 'podpond-system', 'create', 'secret', 'tls', $secretName,
        "--cert=$leaf", "--key=$leafKey", '--dry-run=client', '-o', 'json')
    Apply-Document ($secretSpec -join [Environment]::NewLine)
}
Apply-Document (Get-Content -LiteralPath (Join-Path $canonical 'traefik-worker-service.example.yaml') -Raw)
$routeYaml = Get-Content -LiteralPath (Join-Path $canonical 'traefik-private.example.yaml') -Raw
$routeYaml = $routeYaml.Replace('podpond.example.internal', $names['podpond-operator-tls'])
$routeYaml = $routeYaml.Replace('podpond-alerts.example.internal', $names['podpond-alertmanager-tls'])
$routeYaml = $routeYaml.Replace('podpond-workers.example.internal', $names['podpond-worker-tls'])
Apply-Document $routeYaml

$privateService = 'podpond-private-traefik.kube-system.svc.cluster.local'
$workerService = 'podpond-worker-https.kube-system.svc.cluster.local'
$dnsRules = $names.Keys | ForEach-Object {
    $destination = if ($_ -eq 'podpond-worker-tls') { $workerService } else { $privateService }
    "rewrite stop name exact $($names[$_]) $destination answer auto"
}
Apply-Document (@{
    apiVersion = 'v1'
    kind = 'ConfigMap'
    metadata = @{ name = 'coredns-custom'; namespace = 'kube-system' }
    data = @{ 'podpond.override' = (($dnsRules -join [Environment]::NewLine) + [Environment]::NewLine) }
} | ConvertTo-Json -Depth 8)
Invoke-Kube @('-n', 'kube-system', 'rollout', 'restart', 'deployment/coredns')
Invoke-Kube @('-n', 'kube-system', 'rollout', 'status', 'deployment/coredns', '--timeout=120s')

if ($TrustCurrentUser) {
    $pemText = [IO.File]::ReadAllText($ca)
    $createFromPem = [System.Security.Cryptography.X509Certificates.X509Certificate2].GetMethod('CreateFromPem', [Type[]]@([string]))
    if ($createFromPem) {
        $caCertificate = [System.Security.Cryptography.X509Certificates.X509Certificate2]::CreateFromPem($pemText)
    } else {
        $base64 = ($pemText -replace '-----BEGIN CERTIFICATE-----', '' -replace '-----END CERTIFICATE-----', '' -replace '\s+', '')
        $caCertificate = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2 (,[Convert]::FromBase64String($base64))
    }
    $certificateStore = New-Object System.Security.Cryptography.X509Certificates.X509Store ('Root', 'CurrentUser')
    try {
        $certificateStore.Open('ReadWrite')
        if (!$certificateStore.Certificates.Find('FindByThumbprint', $caCertificate.Thumbprint, $false).Count) {
            $certificateStore.Add($caCertificate)
        }
    } finally {
        $certificateStore.Dispose()
        $caCertificate.Dispose()
    }
}

Write-Output "Gateway CA: $ca"
