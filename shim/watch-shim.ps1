#!/usr/bin/env pwsh
# watch-shim.ps1 — clean real-time view of shim activity
# Run from repo root:  .\shim\watch-shim.ps1
#
# Shows: task creates, steers, RPCs, errors, new assistant/user events
# Hides: the constant events-poll flood

$logDir = "$PSScriptRoot\shim-logs"
$seen   = @{}

# Colour helpers
function col($c, $s) { Write-Host $s -ForegroundColor $c -NoNewline; Write-Host "" }

Write-Host "`n=== shim watcher ===" -ForegroundColor Cyan
Write-Host "Watching: $logDir" -ForegroundColor DarkGray
Write-Host "Hiding:   events-poll noise | Showing: task/steer/rpc/errors/new-events" -ForegroundColor DarkGray
Write-Host ("-" * 70) -ForegroundColor DarkGray

# Track per-session event counts so we can report ONLY new events
$sessionEventCounts = @{}

while ($true) {
    $files = Get-ChildItem $logDir -Filter "*.json" -ErrorAction SilentlyContinue |
             Where-Object { -not $seen[$_.FullName] }

    foreach ($f in ($files | Sort-Object LastWriteTime)) {
        $seen[$f.FullName] = $true
        try {
            $j = Get-Content $f.FullName -Raw | ConvertFrom-Json -ErrorAction Stop
        } catch { continue }

        $ts   = if ($j.loggedAt) { ([DateTime]$j.loggedAt).ToString("HH:mm:ss.fff") }
                else { (Get-Date).ToString("HH:mm:ss.fff") }
        $kind = $j.kind

        switch ($kind) {

            "task-create" {
                $id   = $j.sessionId
                $body = $j.request.bodyRaw
                col Cyan "[$ts] ✦ TASK CREATE  sessionId=$id"
                col DarkGray "           body: $body"
            }

            "steer" {
                $sid     = $j.sessionId
                $content = $j.steer.content
                $extId   = $j.steer.external_id
                $short   = if ($content -and $content.Length -gt 80) { $content.Substring(0,80) + "…" } else { $content }
                col Yellow "[$ts] ▶ STEER        sessionId=$sid extId=$extId"
                col Yellow "           msg: $short"
            }

            "rpc" {
                $sid    = $j.sessionId
                $method = $j.rpc.method
                col Magenta "[$ts] ⚡ RPC          sessionId=$sid method=$method"
            }

            "catchall" {
                $method = $j.request.method
                $url    = $j.request.url
                $status = $j.response.status
                col Red "[$ts] ⚠ CATCHALL     $method $url → $status"
            }

            "proxy" {
                $url    = $j.request.url
                $status = $j.response.status
                $msg    = $j.response.body.message
                col DarkYellow "[$ts] ⤷ PROXY        $url → HTTP $status ($msg)"
            }

            "pod-forward" {
                # low-noise: only show if pod returned an error
                $status = $j.podStatus
                if ($status -and $status -ge 400) {
                    col Red "[$ts] ✗ POD-ERR      HTTP $status"
                }
            }

            "events" {
                # Only report when a session sees NEW events (count increased)
                $sid      = $j.taskId
                $newCount = [int]$j.count
                $oldCount = if ($sessionEventCounts[$sid]) { $sessionEventCounts[$sid] } else { 0 }
                if ($newCount -gt $oldCount) {
                    $delta = $newCount - $oldCount
                    col Green "[$ts] ↓ EVENTS POLL  sessionId=$sid  +$delta new (total=$newCount)"
                    $sessionEventCounts[$sid] = $newCount
                }
                # If count unchanged: silent (polling noise)
            }

            default {
                # Anything else we haven't classified — show it
                col DarkGray "[$ts] ? $kind"
            }
        }
    }

    Start-Sleep -Milliseconds 300
}
