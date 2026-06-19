<#
.SYNOPSIS
  Runs the GitHub Copilot CLI with --cloud, pointed at the local shim.

.DESCRIPTION
  Sets the Mission Control env vars so the CLI's --cloud allocation POST hits the
  shim instead of the real GitHub backend, then launches the interactive CLI.

  IMPORTANT: The shim must already be running in another terminal:
      .\run-shim.ps1

  ── Auth-DISABLED mode (default, local/stub/k3d dev) ────────────────────────
  When the shim is started WITHOUT GITHUB_TOKEN_AUTH=1 (the default), it accepts
  any bearer token — including the fake JWT this script injects. The COPILOT_FORCE_STUB
  path and all automated test harnesses use this mode. No GitHub credentials needed
  beyond the initial `copilot auth login` gate that the CLI itself enforces.

  ── Auth-ENABLED mode (GITHUB_TOKEN_AUTH=1, AKS public deployment) ──────────
  When the shim runs with GITHUB_TOKEN_AUTH=1 it validates every bearer token
  against GitHub's /user API. A fake or placeholder token will correctly fail
  with 401. To use this mode you MUST supply a genuine GitHub OAuth token.

  Option A — let the CLI supply its own token (recommended):
      Leave COPILOT_MC_ACCESS_TOKEN unset. The CLI will use the gho_… token
      from the local `copilot auth login` session automatically.

  Option B — supply the token explicitly:
      $env:COPILOT_MC_ACCESS_TOKEN = (gh auth token)
      Then run this script (or set COPILOT_MC_BASE_URL manually and launch
      `gh copilot -- --experimental --cloud`).

  DO NOT inject a placeholder JWT when GITHUB_TOKEN_AUTH=1 — it will be
  rejected by the shim with 401 before any pod is allocated.

.PARAMETER Port
  Port the shim is listening on. Default: 7777.

.PARAMETER AuthEnabled
  Switch: when present, does NOT inject the fake JWT (use for auth-on deployments).
  By default (auth-disabled flow) a fake JWT is injected so the stub dev path works
  without a real GitHub session.

.EXAMPLE
  .\run-with-shim.ps1                   # auth-disabled, fake JWT (local dev / stub)
  .\run-with-shim.ps1 -AuthEnabled      # auth-enabled, real token required
#>
param(
  [int]$Port = 7777,
  [switch]$AuthEnabled
)

$ErrorActionPreference = "Stop"
$BaseUrl = "http://localhost:$Port/agents"

# --- Point Mission Control calls at the shim ---
$env:COPILOT_MC_BASE_URL = $BaseUrl

if ($AuthEnabled) {
  # Auth-ENABLED path: do NOT inject a fake token.
  # Leave COPILOT_MC_ACCESS_TOKEN unset so the CLI forwards the user's own
  # gho_… GitHub OAuth token from `copilot auth login`.
  # Alternatively, set it explicitly:  $env:COPILOT_MC_ACCESS_TOKEN = (gh auth token)
  Remove-Item Env:COPILOT_MC_ACCESS_TOKEN -ErrorAction SilentlyContinue

  Write-Host ""
  Write-Host "==================== Run CLI via Shim (AUTH ON) ===================" -ForegroundColor Yellow
  Write-Host " COPILOT_MC_BASE_URL     = $env:COPILOT_MC_BASE_URL"
  Write-Host " COPILOT_MC_ACCESS_TOKEN = (unset — CLI will use its own gho_… token)"
  Write-Host " Shim must be running with GITHUB_TOKEN_AUTH=1"
  Write-Host "   To verify: GET http://localhost:$Port/healthz"
  Write-Host "====================================================================" -ForegroundColor Yellow
  Write-Host ""
  Write-Host "[run-with-shim] Auth-enabled mode: the shim validates tokens against GitHub." -ForegroundColor Yellow
  Write-Host "[run-with-shim] Make sure you have run: copilot auth login" -ForegroundColor Yellow
} else {
  # Auth-DISABLED path (default): inject a fake JWT-shaped value.
  # createCloudTask uses COPILOT_MC_ACCESS_TOKEN as the bearer if set. We inject a
  # fake JWT-shaped value; if the CLI demands real auth at an earlier gate,
  # run `copilot auth login` once first.
  $FakeJwt = "eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0.eyJzdWIiOiJzaGltLXBvYyIsInNjb3BlIjoiY29waWxvdCJ9."
  $env:COPILOT_MC_ACCESS_TOKEN = $FakeJwt

  Write-Host ""
  Write-Host "==================== Run CLI via Shim ====================" -ForegroundColor Cyan
  Write-Host " COPILOT_MC_BASE_URL     = $env:COPILOT_MC_BASE_URL"
  Write-Host " COPILOT_MC_ACCESS_TOKEN = (fake JWT, $($FakeJwt.Length) chars)"
  Write-Host " Auth: DISABLED (default — stub/local/k3d dev flow)"
  Write-Host "=========================================================" -ForegroundColor Cyan
  Write-Host ""
  Write-Host "[run-with-shim] Make sure the shim is running:  .\run-shim.ps1" -ForegroundColor Yellow
}

Write-Host "[run-with-shim] Launching: gh copilot -- --experimental --cloud" -ForegroundColor Green
Write-Host ""

if (-not (Get-Command gh -ErrorAction SilentlyContinue)) {
  Write-Error "gh (GitHub CLI) not found on PATH."
  exit 1
}

# If the fake token gets rejected by an earlier auth gate, re-run after:
#   copilot auth login
& gh copilot -- --experimental --cloud

