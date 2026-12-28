<#
  Installs Vigilante on an Ubuntu server, or updates it, over SSH: the engine, its database and the
  web app. The server gets a version from GitHub, never the files on this PC.

  .\scripts\deploy-server.ps1 -VpsHost azureuser@203.0.113.10 -KeyPath C:\Users\me\.ssh\server_key
#>
param(
  [Parameter(Mandatory = $true)]
  [string]$VpsHost,      # e.g. ubuntu@203.0.113.10
  [string]$KeyPath = "", # Optional path to the SSH private key
  [int]$Port = 22,
  [ValidatePattern('^[A-Za-z0-9._/-]+$')]
  [string]$Version = "main" # Branch, tag or commit
)

$ErrorActionPreference = "Stop"
$BootstrapScript = Join-Path $PSScriptRoot "..\engine\deploy\vps\bootstrap-ubuntu.sh"
if (-not (Test-Path $BootstrapScript)) { throw "Missing bootstrap script: $BootstrapScript" }

$SshArgs = @("-p", "$Port", "-o", "StrictHostKeyChecking=accept-new")
$ScpArgs = @("-P", "$Port", "-o", "StrictHostKeyChecking=accept-new")
if ($KeyPath -ne "") {
  if (-not (Test-Path $KeyPath)) { throw "SSH key file not found: $KeyPath" }
  $SshArgs += @("-i", $KeyPath)
  $ScpArgs += @("-i", $KeyPath)
}

Write-Host "[1/2] Sending the set-up script to $VpsHost..."
& scp @ScpArgs $BootstrapScript "${VpsHost}:/tmp/vigilante-bootstrap.sh"
if ($LASTEXITCODE -ne 0) { throw "The set-up script could not be sent." }

Write-Host "[2/2] Installing Vigilante ($Version)..."
& ssh @SshArgs $VpsHost "sed -i 's/\r$//' /tmp/vigilante-bootstrap.sh && sudo bash /tmp/vigilante-bootstrap.sh '$Version'"
if ($LASTEXITCODE -ne 0) { throw "The installation did not finish. The messages above say why." }

$KeyHint = if ($KeyPath) { " -KeyPath '$KeyPath'" } else { "" }
Write-Host ""
Write-Host "Done. Open the app with:"
Write-Host "  .\scripts\tunnel-vps.ps1 -VpsHost $VpsHost$KeyHint"
