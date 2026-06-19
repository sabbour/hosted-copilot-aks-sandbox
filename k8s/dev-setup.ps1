#requires -Version 5.1
<#
.SYNOPSIS
    Local dev setup for the Copilot sandbox on a kind cluster.

.DESCRIPTION
    Creates a kind cluster named "copilot-sandbox" (if missing), applies the
    namespace + RBAC, and prints how to build and load the pod image. Idempotent:
    safe to re-run.

.EXAMPLE
    ./k8s/dev-setup.ps1
#>
[CmdletBinding()]
param(
    [string]$ClusterName = "copilot-sandbox",
    [string]$ImageTag = "copilot-sandbox-pod:latest"
)

$ErrorActionPreference = "Stop"

# Resolve repo root from this script's location so paths work from any CWD.
$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
$K8sDir = Join-Path $RepoRoot "k8s"

function Test-Command([string]$Name) {
    return [bool](Get-Command $Name -ErrorAction SilentlyContinue)
}

Write-Host "==> Checking prerequisites" -ForegroundColor Cyan

if (-not (Test-Command "kind")) {
    Write-Host "kind is not installed." -ForegroundColor Red
    Write-Host ""
    Write-Host "Install it with one of:" -ForegroundColor Yellow
    Write-Host "  winget install Kubernetes.kind"
    Write-Host "  choco install kind"
    Write-Host "  go install sigs.k8s.io/kind@latest"
    Write-Host "Docs: https://kind.sigs.k8s.io/docs/user/quick-start/#installation"
    exit 1
}
kind --version

if (-not (Test-Command "kubectl")) {
    Write-Host "kubectl is not installed." -ForegroundColor Red
    Write-Host "Install: https://kubernetes.io/docs/tasks/tools/#kubectl" -ForegroundColor Yellow
    Write-Host "  winget install Kubernetes.kubectl"
    exit 1
}

if (-not (Test-Command "docker")) {
    Write-Host "WARNING: docker not found. You'll need it to build/load the pod image." -ForegroundColor Yellow
}

Write-Host ""
Write-Host "==> Ensuring kind cluster '$ClusterName'" -ForegroundColor Cyan
$existing = (kind get clusters 2>$null)
if ($existing -contains $ClusterName) {
    Write-Host "Cluster '$ClusterName' already exists — skipping create."
} else {
    Write-Host "Creating cluster '$ClusterName'..."
    kind create cluster --name $ClusterName
}

Write-Host ""
Write-Host "==> Applying namespace + RBAC + shim resources" -ForegroundColor Cyan
kubectl apply -k $K8sDir

Write-Host ""
Write-Host "==> Cluster ready." -ForegroundColor Green
Write-Host ""
Write-Host "Next steps — build and load the pod image into kind (run from the repo root):" -ForegroundColor Yellow
Write-Host ""
Write-Host "  # Build for linux/amd64 (KAS target arch; required on ARM64 dev machines)"
Write-Host "  docker buildx build --platform linux/amd64 -t $ImageTag copilot-sandbox"
Write-Host ""
Write-Host "  # Load the image into the kind cluster so pods can pull it locally"
Write-Host "  kind load docker-image $ImageTag --name $ClusterName"
Write-Host ""
Write-Host "To build and load the shim image:" -ForegroundColor Yellow
Write-Host "  docker build -t copilot-sandbox-shim:latest shim/"
Write-Host "  kind load docker-image copilot-sandbox-shim:latest --name $ClusterName"
Write-Host ""
Write-Host "Verify RBAC/namespace:" -ForegroundColor Yellow
Write-Host "  kubectl get ns copilot-sandbox"
Write-Host "  kubectl -n copilot-sandbox get sa,role,rolebinding"
Write-Host ""
Write-Host "Tear down when done:" -ForegroundColor Yellow
Write-Host "  kind delete cluster --name $ClusterName"
