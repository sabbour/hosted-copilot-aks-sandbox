#requires -Version 5.1
<#
.SYNOPSIS
    Stand up a local single-node K3s cluster (via k3d) and install the
    hosted-copilot-sandbox dependencies: agent-sandbox v0.4.6 controller,
    Gateway API (Traefik), and the agent-sandbox X-Sandbox-ID router.

.DESCRIPTION
    Reproducible setup captured by Basher (2026-06-18). Designed for a Windows
    host with Docker Desktop. K3s does not run natively on Windows; we run it
    inside Docker using k3d (k3s-in-Docker).

    Re-running is broadly idempotent: existing cluster is deleted and recreated
    when -Recreate is passed; manifest applies are declarative.

.NOTES
    Verified environment (2026-06-18):
      Host:           Windows ARM64, Docker Desktop 29.5.3, WSL2 (Ubuntu-24.04)
      k3d:            v5.9.0   (amd64 binary; runs under Windows x64 emulation)
      k3s:            v1.35.5+k3s1
      helm:           v4.2.1
      agent-sandbox:  v0.4.6   (registry.k8s.io/agent-sandbox/agent-sandbox-controller:v0.4.6)
      Gateway API:    v1.4.0 standard channel (bundled in K3s)
      Gateway impl:   Traefik 3.6.13 (chart 39.0.7) -> gatewayClassName: traefik
      Router image:   sandbox-router:v0.4.6 (built locally from agent-sandbox v0.4.6 sources)
#>
[CmdletBinding()]
param(
    [string]$ClusterName = "copilot-sandbox",
    [string]$AgentSandboxVersion = "v0.4.6",
    [switch]$Recreate
)

$ErrorActionPreference = "Stop"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Definition

function Write-Step($msg) { Write-Host "`n=== $msg ===" -ForegroundColor Cyan }

# ---------------------------------------------------------------------------
# STEP 0 - Prereqs / lightweight CLIs (user-space)
# ---------------------------------------------------------------------------
Write-Step "STEP 0: Prerequisites"
$bin = Join-Path $env:USERPROFILE "bin"
New-Item -ItemType Directory -Force -Path $bin | Out-Null
if ($env:PATH -notlike "*$bin*") { $env:PATH = "$bin;$env:PATH" }

# Docker must be present & running (we do NOT install Docker Desktop here).
docker version --format '{{.Server.Version}}' | Out-Null
if ($LASTEXITCODE -ne 0) { throw "Docker is not running. Start Docker Desktop and retry." }

# k3d (k3s-in-Docker). NOTE: upstream publishes no windows-arm64 asset; the
# amd64 binary runs fine under Windows 11 x64 emulation.
if (-not (Get-Command k3d -ErrorAction SilentlyContinue)) {
    Write-Host "Installing k3d v5.9.0 -> $bin\k3d.exe"
    Invoke-WebRequest -Uri "https://github.com/k3d-io/k3d/releases/download/v5.9.0/k3d-windows-amd64.exe" `
        -OutFile (Join-Path $bin "k3d.exe")
}

# helm (optional for this flow, handy for ops). Installed via winget if missing.
if (-not (Get-Command helm -ErrorAction SilentlyContinue)) {
    Write-Host "Installing helm via winget"
    winget install --id Helm.Helm -e --accept-package-agreements --accept-source-agreements --disable-interactivity
}

k3d version

# ---------------------------------------------------------------------------
# STEP 1 - Cluster
# ---------------------------------------------------------------------------
Write-Step "STEP 1: Create k3d cluster '$ClusterName'"
$existing = (k3d cluster list -o json | ConvertFrom-Json) | Where-Object { $_.name -eq $ClusterName }
if ($existing -and $Recreate) {
    k3d cluster delete $ClusterName
    $existing = $null
}
if (-not $existing) {
    # Map host 8081->LB:80 and 8443->LB:443 so the Traefik Gateway is reachable.
    k3d cluster create $ClusterName --servers 1 --agents 0 `
        --port "8081:80@loadbalancer" --port "8443:443@loadbalancer" `
        --wait --timeout 180s
}
kubectl config use-context "k3d-$ClusterName"

# Docker Desktop on WSL2 sometimes writes the apiserver URL as
# https://host.docker.internal:<port>, which can resolve to the wrong IP on the
# Windows host. The published port is reachable on loopback, so repoint it.
$server = kubectl config view --minify -o jsonpath='{.clusters[0].cluster.server}'
if ($server -like "*host.docker.internal*") {
    $port = ($server -split ':')[-1]
    Write-Host "Repointing kube apiserver host.docker.internal -> 127.0.0.1:$port"
    kubectl config set-cluster "k3d-$ClusterName" --server="https://127.0.0.1:$port" | Out-Null
}
kubectl get nodes -o wide

# ---------------------------------------------------------------------------
# STEP 2 - agent-sandbox controller (CRDs + controller)
# ---------------------------------------------------------------------------
Write-Step "STEP 2: Install agent-sandbox $AgentSandboxVersion"
$base = "https://github.com/kubernetes-sigs/agent-sandbox/releases/download/$AgentSandboxVersion"
# Core first (creates namespace agent-sandbox-system + Sandbox CRD + controller)...
kubectl apply -f "$base/manifest.yaml"
# ...then extensions (SandboxTemplate / SandboxWarmPool / SandboxClaim).
kubectl apply -f "$base/extensions.yaml"
kubectl -n agent-sandbox-system rollout status deploy/agent-sandbox-controller --timeout=120s
kubectl get crd | Select-String "agents.x-k8s.io"

# ---------------------------------------------------------------------------
# STEP 3 - Gateway API (Traefik, bundled with K3s)
# ---------------------------------------------------------------------------
Write-Step "STEP 3: Enable Traefik Gateway API provider"
# Gateway API CRDs (v1.4.0 standard) ship with K3s already. We only need to turn
# on Traefik's kubernetesGateway provider, which registers GatewayClass 'traefik'
# (controllerName traefik.io/gateway-controller) and reuses the existing LB.
@'
apiVersion: helm.cattle.io/v1
kind: HelmChartConfig
metadata:
  name: traefik
  namespace: kube-system
spec:
  valuesContent: |-
    providers:
      kubernetesGateway:
        enabled: true
    gateway:
      enabled: false
'@ | kubectl apply -f -

Write-Host "Waiting for GatewayClass 'traefik' to be Accepted..."
$accepted = $false
for ($i = 0; $i -lt 30; $i++) {
    Start-Sleep -Seconds 5
    $gc = kubectl get gatewayclass traefik -o jsonpath='{.status.conditions[?(@.type=="Accepted")].status}' 2>$null
    if ($gc -eq "True") { $accepted = $true; break }
}
if (-not $accepted) { throw "GatewayClass 'traefik' was not Accepted in time." }
kubectl get gatewayclass

# ---------------------------------------------------------------------------
# STEP 4 - agent-sandbox router (X-Sandbox-ID reverse proxy)
# ---------------------------------------------------------------------------
Write-Step "STEP 4: Build + deploy sandbox-router"
$routerDir = Join-Path $ScriptDir "sandbox-router"
$routerImg = "sandbox-router:$AgentSandboxVersion"
# Build from vendored agent-sandbox v0.4.6 router sources (no upstream image is published).
docker build -t $routerImg $routerDir
# Load the locally-built image into the k3d node (imagePullPolicy: Never in the manifest).
k3d image import $routerImg -c $ClusterName
kubectl create namespace sandbox-router --dry-run=client -o yaml | kubectl apply -f -
kubectl apply -n sandbox-router -f (Join-Path $routerDir "sandbox_router.deploy.yaml")
kubectl -n sandbox-router rollout status deploy/sandbox-router-deployment --timeout=120s

# ---------------------------------------------------------------------------
# Verification
# ---------------------------------------------------------------------------
Write-Step "Verification"
kubectl get nodes
kubectl -n agent-sandbox-system get pods
kubectl get gatewayclass
kubectl -n sandbox-router get pods,svc
Write-Host "`nSetup complete." -ForegroundColor Green
Write-Host "gatewayClassName for Gateway/HTTPRoute manifests: traefik" -ForegroundColor Green
Write-Host "Router service: sandbox-router-svc.sandbox-router.svc.cluster.local:8080" -ForegroundColor Green
