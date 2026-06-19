#requires -Version 5.1
<#
.SYNOPSIS
    Build the copilot-sandbox Docker image and import it into the local K3s cluster.

.DESCRIPTION
    Builds copilot-sandbox/Dockerfile for the current host architecture (ARM64 or AMD64),
    then imports the image directly into K3s containerd via WSL2.
    K3s does not use the Docker daemon, so docker push / kind load won't work —
    this script uses docker save | k3s ctr images import instead.

.PARAMETER ImageTag
    Tag for the built image. Default: copilot-sandbox-pod:latest

.PARAMETER Platform
    Override the build platform (e.g. linux/amd64 for cross-builds).
    By default, detects the host architecture automatically.

.PARAMETER WslDistro
    WSL2 distro where K3s is running. Default: Ubuntu-24.04

.PARAMETER SkipBuild
    Skip the docker build step and only import the existing image.

.EXAMPLE
    # Normal build + import for local ARM64 K3s:
    .\k8s\build-and-import.ps1

.EXAMPLE
    # Cross-build for amd64 KAS target:
    .\k8s\build-and-import.ps1 -Platform linux/amd64

.EXAMPLE
    # Just re-import an already-built image:
    .\k8s\build-and-import.ps1 -SkipBuild
#>
[CmdletBinding()]
param(
    [string]$ImageTag   = "copilot-sandbox-pod:latest",
    [string]$Platform   = "",
    [string]$WslDistro  = "Ubuntu-24.04",
    [switch]$SkipBuild
)

$ErrorActionPreference = "Stop"

$RepoRoot   = Resolve-Path (Join-Path $PSScriptRoot "..")
$DockerCtx  = Join-Path $RepoRoot "copilot-sandbox"

function Write-Step([string]$msg) {
    Write-Host ""
    Write-Host "==> $msg" -ForegroundColor Cyan
}

function Write-Ok([string]$msg) {
    Write-Host "    $msg" -ForegroundColor Green
}

function Write-Warn([string]$msg) {
    Write-Host "    WARNING: $msg" -ForegroundColor Yellow
}

# ── Prerequisites ──────────────────────────────────────────────────────────────

Write-Step "Checking prerequisites"

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    Write-Error "docker not found. Start Docker Desktop and retry."
    exit 1
}

$dockerInfo = docker info 2>&1
if ($LASTEXITCODE -ne 0) {
    Write-Error "Docker daemon is not running. Start Docker Desktop and retry."
    exit 1
}
Write-Ok "Docker daemon: OK"

# Check WSL2 distro is available
$wslList = wsl --list --quiet 2>&1
if ($wslList -notmatch [regex]::Escape($WslDistro)) {
    Write-Error "WSL2 distro '$WslDistro' not found. Run: wsl --list"
    exit 1
}
Write-Ok "WSL2 distro '$WslDistro': found"

# Check K3s is installed in WSL2
$k3sCheck = wsl -d $WslDistro -- sh -c "command -v k3s" 2>&1
if ($LASTEXITCODE -ne 0 -or -not $k3sCheck) {
    Write-Error "k3s not found in WSL2 distro '$WslDistro'. Install K3s first."
    exit 1
}
Write-Ok "K3s in WSL2: $k3sCheck"

# Check K3s node is ready
$nodeStatus = kubectl get nodes --no-headers 2>&1 | Select-String "Ready"
if (-not $nodeStatus) {
    Write-Warn "No Ready K3s nodes found. Proceeding anyway — import will still work."
} else {
    Write-Ok "K3s cluster: $($nodeStatus.ToString().Trim())"
}

# ── Determine build platform ───────────────────────────────────────────────────

if (-not $SkipBuild) {
    Write-Step "Resolving build platform"

    if ($Platform) {
        Write-Ok "Using explicit platform: $Platform"
    } else {
        # Detect host arch
        $arch = (Get-ComputerInfo -Property CsProcessors).CsProcessors[0].Architecture
        # 0=x86, 5=ARM, 9=x86_64, 12=ARM64
        if ($arch -in @(5, 12)) {
            $Platform = "linux/arm64"
        } else {
            $Platform = "linux/amd64"
        }
        Write-Ok "Detected host arch $arch → building for $Platform"
    }

    # ── Docker build ───────────────────────────────────────────────────────────

    Write-Step "Building image: $ImageTag  (context: copilot-sandbox/)"

    $buildArgs = @(
        "build",
        "--platform", $Platform,
        "--tag", $ImageTag,
        $DockerCtx
    )

    Write-Host "    docker $($buildArgs -join ' ')" -ForegroundColor DarkGray
    Write-Host ""

    & docker @buildArgs
    if ($LASTEXITCODE -ne 0) {
        Write-Error "docker build failed (exit $LASTEXITCODE)."
        exit $LASTEXITCODE
    }
    Write-Ok "Build complete: $ImageTag"
}

# ── Import into K3s ───────────────────────────────────────────────────────────

Write-Step "Importing '$ImageTag' into K3s containerd"
Write-Host "    (docker save → wsl k3s ctr images import)" -ForegroundColor DarkGray
Write-Host ""

# Stream image tar directly from Docker into K3s containerd via WSL2 pipe.
# We use cmd /c to avoid PowerShell's re-encoding of binary stdin.
$importCmd = "docker save `"$ImageTag`" | wsl -d $WslDistro -- sudo k3s ctr images import -"
Write-Host "    $importCmd" -ForegroundColor DarkGray
Write-Host ""

cmd /c $importCmd
if ($LASTEXITCODE -ne 0) {
    Write-Error "k3s ctr images import failed (exit $LASTEXITCODE)."
    exit $LASTEXITCODE
}

# ── Verify ────────────────────────────────────────────────────────────────────

Write-Step "Verifying image in K3s containerd"
$imageCheck = wsl -d $WslDistro -- sudo k3s ctr images list 2>&1 | Select-String ([regex]::Escape($ImageTag.Split(":")[0]))
if ($imageCheck) {
    Write-Ok "Image present in K3s:"
    $imageCheck | ForEach-Object { Write-Host "    $_" -ForegroundColor White }
} else {
    Write-Warn "Image not found in 'k3s ctr images list' — check import output above."
}

Write-Host ""
Write-Host "Done. " -NoNewline -ForegroundColor Green
Write-Host "To test-schedule a pod, run:" -ForegroundColor White
Write-Host "  kubectl -n copilot-sandbox run sandbox-test --image=$ImageTag --restart=Never --image-pull-policy=Never" -ForegroundColor DarkGray
Write-Host "  kubectl -n copilot-sandbox get pod sandbox-test"
Write-Host "  kubectl -n copilot-sandbox delete pod sandbox-test"
