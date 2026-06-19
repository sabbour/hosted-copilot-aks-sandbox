#!/usr/bin/env bash
# 10-build-push-images.sh -- Build and push container images to ACR via 'az acr build'.
#
# Builds three images:
#   copilot-sandbox-shim  -- Node.js shim server  (context: shim/)
#   copilot-session       -- .NET CopilotSession  (context: copilot-sandbox/CopilotSession/)
#   sandbox-router        -- Event-proxy router   (context: scripts/sandbox-router/)
#
# No local Docker daemon required; 'az acr build' uploads the context to ACR
# and runs the build on a managed ACR agent.
#
# Requires: Azure CLI 2.80.0+, .NET 9 SDK (for the CopilotSession pre-publish step).
# Run from the REPO ROOT (the directory containing shim/ and copilot-sandbox/).
#
# Usage:
#   export ACR_NAME=<name-from-00-create-cluster>
#   export IMAGE_TAG=aks1        # optional; defaults to aks1
#   bash scripts/aks/10-build-push-images.sh

set -euo pipefail

# -- Fixed parameters ---------------------------------------------------------
SUBSCRIPTION="26fe00f8-9173-4872-9134-bb1d2e00343a"

# -- Variables ----------------------------------------------------------------
RESOURCE_GROUP="${RESOURCE_GROUP:-copilot-sandbox-rg}"
# ACR_NAME must be the name created in 00-create-cluster.sh.
ACR_NAME="${ACR_NAME:?ACR_NAME must be set. Export it from the output of 00-create-cluster.sh.}"
IMAGE_TAG="${IMAGE_TAG:-aks1}"
ACR_LOGIN_SERVER="${ACR_NAME}.azurecr.io"

echo "=== Building and pushing images ==="
echo "  ACR:       ${ACR_LOGIN_SERVER}"
echo "  Image tag: ${IMAGE_TAG}"
echo ""

az account set --subscription "${SUBSCRIPTION}"

# -- Image 1: copilot-sandbox-shim --------------------------------------------
# Dockerfile: shim/Dockerfile
# Build context: shim/
# Self-contained: no pre-build step needed (all sources are in the context).
echo "--- Building copilot-sandbox-shim ---"
az acr build \
  --registry "${ACR_NAME}" \
  --resource-group "${RESOURCE_GROUP}" \
  --image "copilot-sandbox-shim:${IMAGE_TAG}" \
  --file shim/Dockerfile \
  shim/

# -- Image 2: copilot-session -------------------------------------------------
# Dockerfile: copilot-sandbox/CopilotSession/Dockerfile
# Build context: copilot-sandbox/CopilotSession/
#
# Multi-stage build: the SDK stage compiles on Linux inside the ACR agent,
# so no local 'dotnet publish' is needed and source paths in stack traces
# are Linux paths. The .NET SDK image downloads the linux-x64 native Copilot
# CLI binary (GitHub.Copilot.SDK NuGet) during restore and preserves its
# execute bit — no chmod hack required.
# Requires: nothing local beyond Azure CLI.

echo ""
echo "--- Building copilot-session (multi-stage, no local publish needed) ---"
az acr build \
  --registry "${ACR_NAME}" \
  --resource-group "${RESOURCE_GROUP}" \
  --image "copilot-session:${IMAGE_TAG}" \
  --file copilot-sandbox/CopilotSession/Dockerfile \
  copilot-sandbox/CopilotSession/

# -- Image 3: sandbox-router --------------------------------------------------
# Dockerfile: scripts/sandbox-router/Dockerfile
# Build context: scripts/sandbox-router/
# The router is vendored/stable; it is built here so new IMAGE_TAG tags exist in
# ACR. 20-deploy.sh pins ROUTER_IMAGE_TAG independently (defaults to aks1).
echo ""
echo "--- Building sandbox-router ---"
az acr build \
  --registry "${ACR_NAME}" \
  --resource-group "${RESOURCE_GROUP}" \
  --image "sandbox-router:${IMAGE_TAG}" \
  --file scripts/sandbox-router/Dockerfile \
  scripts/sandbox-router/

# -- Summary ------------------------------------------------------------------
echo ""
echo "=== Images pushed successfully ==="
echo ""
echo "  ACR login server (use as __ACR_LOGIN_SERVER__ reference):"
echo "    ${ACR_LOGIN_SERVER}"
echo ""
echo "  Images:"
echo "    ${ACR_LOGIN_SERVER}/copilot-sandbox-shim:${IMAGE_TAG}"
echo "    ${ACR_LOGIN_SERVER}/copilot-session:${IMAGE_TAG}"
echo "    ${ACR_LOGIN_SERVER}/sandbox-router:${IMAGE_TAG}"
echo ""
echo "Export for the deploy step:"
echo "  export ACR_NAME=${ACR_NAME}"
echo "  export IMAGE_TAG=${IMAGE_TAG}"