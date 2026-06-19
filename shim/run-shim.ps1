<#
.SYNOPSIS
  Starts the Copilot sandbox shim and prints instructions for running the CLI.

.DESCRIPTION
  Launches shim/server.js (foreground by default) and tells you how to point the
  GitHub Copilot CLI at it via COPILOT_MC_BASE_URL.

.PARAMETER Port
  Port for the shim to listen on. Default: 7777.

.PARAMETER Background
  If set, starts the shim as a background job instead of foreground.

.EXAMPLE
  .\run-shim.ps1
  .\run-shim.ps1 -Port 8888
  .\run-shim.ps1 -Background
#>
param(
  [int]$Port = 7777,
  [switch]$Background
)

$ErrorActionPreference = "Stop"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$Server = Join-Path $ScriptDir "server.js"
$BaseUrl = "http://localhost:$Port/agents"

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Error "Node.js not found on PATH. Install Node.js v24+ and retry."
  exit 1
}

Write-Host ""
Write-Host "==================== Copilot Sandbox Shim ====================" -ForegroundColor Cyan
Write-Host " Shim entrypoint : $Server"
Write-Host " Listening on    : http://localhost:$Port"
Write-Host " MC base URL     : $BaseUrl"
Write-Host "==============================================================" -ForegroundColor Cyan
Write-Host ""
Write-Host "In a SECOND terminal, run the CLI against the shim:" -ForegroundColor Yellow
Write-Host "  `$env:COPILOT_MC_BASE_URL = `"$BaseUrl`""
Write-Host "  gh copilot -- --experimental --cloud"
Write-Host ""
Write-Host "Or just use the helper:  .\run-with-shim.ps1" -ForegroundColor Yellow
Write-Host ""

$env:PORT = "$Port"

if ($Background) {
  $job = Start-Job -ScriptBlock {
    param($node, $server, $port)
    $env:PORT = "$port"
    & node $server
  } -ArgumentList "node", $Server, $Port
  Write-Host "[run-shim] Shim started as background job Id=$($job.Id)." -ForegroundColor Green
  Write-Host "[run-shim] View output : Receive-Job -Id $($job.Id) -Keep"
  Write-Host "[run-shim] Stop it     : Stop-Job -Id $($job.Id); Remove-Job -Id $($job.Id)"
} else {
  Write-Host "[run-shim] Starting shim in foreground (Ctrl-C to stop)..." -ForegroundColor Green
  & node $Server
}
