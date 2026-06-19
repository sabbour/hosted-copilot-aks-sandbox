<#
.SYNOPSIS
  Tails shim-logs/ and pretty-prints new JSON log files as they arrive.

.PARAMETER LogDir
  Directory to watch. Defaults to ./shim-logs relative to this script.

.PARAMETER ShowExisting
  If set, prints existing log files once before watching for new ones.

.EXAMPLE
  .\watch-logs.ps1
  .\watch-logs.ps1 -ShowExisting
#>
param(
  [string]$LogDir,
  [switch]$ShowExisting
)

$ErrorActionPreference = "Stop"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $LogDir) { $LogDir = Join-Path $ScriptDir "shim-logs" }

if (-not (Test-Path $LogDir)) {
  New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
}

function Show-LogFile {
  param([string]$Path)
  Write-Host ""
  Write-Host ("-" * 70) -ForegroundColor DarkGray
  Write-Host ">>> $([System.IO.Path]::GetFileName($Path))" -ForegroundColor Cyan
  Write-Host ("-" * 70) -ForegroundColor DarkGray
  try {
    $raw = Get-Content -Raw -LiteralPath $Path
    try {
      $obj = $raw | ConvertFrom-Json
      $obj | ConvertTo-Json -Depth 12
    } catch {
      Write-Host $raw
    }
  } catch {
    Write-Host "(could not read file yet: $($_.Exception.Message))" -ForegroundColor Yellow
  }
}

Write-Host "[watch-logs] Watching $LogDir for new shim log files..." -ForegroundColor Green
Write-Host "[watch-logs] Press Ctrl-C to stop." -ForegroundColor Green

$seen = New-Object System.Collections.Generic.HashSet[string]

if ($ShowExisting) {
  Get-ChildItem -Path $LogDir -Filter *.json -ErrorAction SilentlyContinue |
    Sort-Object LastWriteTime |
    ForEach-Object {
      [void]$seen.Add($_.FullName)
      Show-LogFile -Path $_.FullName
    }
} else {
  # Mark existing files as already-seen so we only show new arrivals.
  Get-ChildItem -Path $LogDir -Filter *.json -ErrorAction SilentlyContinue |
    ForEach-Object { [void]$seen.Add($_.FullName) }
}

while ($true) {
  Start-Sleep -Milliseconds 500
  $files = Get-ChildItem -Path $LogDir -Filter *.json -ErrorAction SilentlyContinue |
           Sort-Object LastWriteTime
  foreach ($f in $files) {
    if (-not $seen.Contains($f.FullName)) {
      [void]$seen.Add($f.FullName)
      Show-LogFile -Path $f.FullName
    }
  }
}
