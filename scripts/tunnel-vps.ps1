<#
  Opens Vigilante on your server in your browser, through a private SSH tunnel. Shifts go on without
  it, so close the window whenever you like.

  .\scripts\tunnel-vps.ps1 -VpsHost azureuser@203.0.113.10 -KeyPath C:\Users\me\.ssh\server_key
#>
param(
  [Parameter(Mandatory = $true)]
  [string]$VpsHost,      # e.g. ubuntu@203.0.113.10
  [string]$KeyPath = "", # Optional path to the SSH private key
  [int]$SshPort = 22,
  [switch]$Database,     # Also open the server's PostgreSQL on this PC, for an app that runs here
  [switch]$NoBrowser
)

$ErrorActionPreference = "Stop"

# GitHub and Google send you back to this address after signing in, so the port is fixed.
$AppPort = 3001
$Url = "http://localhost:$AppPort"
if (Get-NetTCPConnection -LocalPort $AppPort -State Listen -ErrorAction SilentlyContinue) {
  throw "Port $AppPort is in use on this PC. Close the app or the other tunnel that uses it, then try again."
}

$SshArgs = @(
  "-N",
  "-L", "127.0.0.1:${AppPort}:127.0.0.1:${AppPort}",
  "-p", "$SshPort",
  "-o", "ServerAliveInterval=20",
  "-o", "ServerAliveCountMax=3",
  "-o", "ExitOnForwardFailure=yes",
  "-o", "StrictHostKeyChecking=accept-new"
)
if ($Database) { $SshArgs += @("-L", "127.0.0.1:5432:127.0.0.1:5432") }
if ($KeyPath -ne "") {
  if (-not (Test-Path $KeyPath)) { throw "SSH key file not found: $KeyPath" }
  $SshArgs += @("-i", $KeyPath)
}

if (-not $NoBrowser) {
  # Opens the page as soon as the app answers through the tunnel
  Start-Job -ArgumentList $Url -ScriptBlock {
    param($Url)
    foreach ($i in 1..60) {
      try {
        Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 "$Url/api/health" | Out-Null
        Start-Process $Url
        return
      } catch { Start-Sleep -Seconds 1 }
    }
  } | Out-Null
}

Write-Host "Vigilante opens at $Url. Keep this window open while you use it (Ctrl+C to close)."
while ($true) {
  & ssh @SshArgs $VpsHost
  Write-Host "The tunnel closed (exit $LASTEXITCODE). Connecting again in 3 seconds..."
  Start-Sleep -Seconds 3
}
