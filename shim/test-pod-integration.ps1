#requires -Version 5.1
<#
.SYNOPSIS
  End-to-end integration test for the shim <-> pod pipeline (shim v0.4).

.DESCRIPTION
  1. Starts the .NET pod service stub.
  2. Starts the shim with POD_BASE_URL pointed at the pod.
  3. Allocates a session, sends a steer (user_message) to the shim.
  4. Polls the shim's /events until an assistant.message appears.
  5. Prints PASS/FAIL and tears both processes down.

.NOTES
  Defaults can be overridden with env vars:
    POD_PORT   (default 8080)   - pod service port
    SHIM_PORT  (default 7777)   - shim port
#>

$ErrorActionPreference = "Stop"

$repoRoot  = Split-Path -Parent $PSScriptRoot
$podPort   = if ($env:POD_PORT)  { $env:POD_PORT }  else { "8080" }
$shimPort  = if ($env:SHIM_PORT) { $env:SHIM_PORT } else { "7777" }
$podBase   = "http://localhost:$podPort"
$shimBase  = "http://localhost:$shimPort"
$podProc   = $null
$shimProc  = $null
$exitCode  = 1

function Write-Step($msg) { Write-Host "[test] $msg" -ForegroundColor Cyan }
function Write-Pass($msg) { Write-Host "[PASS] $msg" -ForegroundColor Green }
function Write-Fail($msg) { Write-Host "[FAIL] $msg" -ForegroundColor Red }

function Wait-ForHttp($url, $timeoutSec) {
    $deadline = (Get-Date).AddSeconds($timeoutSec)
    while ((Get-Date) -lt $deadline) {
        try {
            Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 3 | Out-Null
            return $true
        } catch {
            Start-Sleep -Milliseconds 500
        }
    }
    return $false
}

try {
    # ---- 1. Start the pod service stub ------------------------------------
    Write-Step "Starting pod service stub on $podBase ..."
    $env:ASPNETCORE_URLS = "http://localhost:$podPort"
    $podProc = Start-Process -FilePath "dotnet" `
        -ArgumentList @("run", "--project", "copilot-sandbox/CopilotSession", "-c", "Release") `
        -WorkingDirectory $repoRoot `
        -PassThru -WindowStyle Hidden

    if (-not (Wait-ForHttp "$podBase/health" 60)) {
        throw "Pod service did not become healthy on $podBase within 60s"
    }
    Write-Step "Pod service healthy."

    # ---- 2. Start the shim in pod mode ------------------------------------
    Write-Step "Starting shim on $shimBase (POD_BASE_URL=$podBase) ..."
    $env:POD_BASE_URL = $podBase
    $env:PORT = $shimPort
    $shimProc = Start-Process -FilePath "node" `
        -ArgumentList @("server.js") `
        -WorkingDirectory (Join-Path $repoRoot "shim") `
        -PassThru -WindowStyle Hidden

    # Allocate a task so the shim creates a session + starts the pod poller.
    Write-Step "Allocating a session via POST $shimBase/agents/tasks ..."
    if (-not (Wait-ForHttp "$shimBase/agents/tasks/ping/events" 30)) {
        throw "Shim did not start within 30s"
    }
    $alloc = Invoke-RestMethod -Uri "$shimBase/agents/tasks" -Method Post `
        -ContentType "application/json" `
        -Body (@{ repositories = @(@{ owner = "octo"; name = "demo" }) } | ConvertTo-Json)
    $taskId = $alloc.id
    Write-Step "Allocated task: $taskId"

    # ---- 3. Send a steer (user_message) -----------------------------------
    Write-Step "Sending steer 'Hello' to the shim ..."
    Invoke-RestMethod -Uri "$shimBase/agents/tasks/$taskId/steer" -Method Post `
        -ContentType "application/json" `
        -Body (@{ type = "user_message"; content = "Hello"; external_id = "test-1" } | ConvertTo-Json) | Out-Null

    # ---- 4. Poll the shim's /events for an assistant.message --------------
    Write-Step "Polling $shimBase/agents/tasks/$taskId/events for assistant.message ..."
    $found = $null
    $deadline = (Get-Date).AddSeconds(30)
    while ((Get-Date) -lt $deadline) {
        $resp = Invoke-RestMethod -Uri "$shimBase/agents/tasks/$taskId/events" -Method Get
        $found = $resp.events | Where-Object { $_.type -eq "assistant.message" } | Select-Object -First 1
        if ($found) { break }
        Start-Sleep -Milliseconds 1000
    }

    # ---- 5. Report --------------------------------------------------------
    if ($found) {
        $msg = $found.data.message
        Write-Pass "assistant.message received: `"$msg`""
        $exitCode = 0
    } else {
        Write-Fail "No assistant.message appeared within 30s"
        $exitCode = 1
    }
}
catch {
    Write-Fail $_.Exception.Message
    $exitCode = 1
}
finally {
    Write-Step "Tearing down ..."
    foreach ($p in @($shimProc, $podProc)) {
        if ($p -and -not $p.HasExited) {
            try { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue } catch {}
        }
    }
}

if ($exitCode -eq 0) { Write-Host "`n=== INTEGRATION TEST PASSED ===" -ForegroundColor Green }
else                 { Write-Host "`n=== INTEGRATION TEST FAILED ===" -ForegroundColor Red }
exit $exitCode
