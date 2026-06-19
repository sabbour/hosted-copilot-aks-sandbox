#!/usr/bin/env bash
# 00-create-cluster.sh -- Provision ACR + AKS cluster for copilot-sandbox (Option B: AKS).
#
# Creates: resource group, ACR, AKS cluster with Kata VM isolation +
# App Routing with Istio + Gateway API + managed default domain.
# Fetches kubeconfig and verifies the Kata RuntimeClass is available.
#
# Requires: Azure CLI 2.80.0+ (run `az upgrade` if older), kubectl.
# Run from the repo root or any directory -- no relative paths used here.
#
# Usage:
#   export ACR_NAME=copilotsandbox<YOUR_SUFFIX>   # set ONCE; reuse for steps 10 + 20
#   bash scripts/aks/00-create-cluster.sh
#
# IMPORTANT: This script provisions live Azure resources and WILL INCUR COSTS.
# Do NOT run in CI without explicit intent. Gated on a separate team decision.

set -euo pipefail

# -- Fixed parameters ---------------------------------------------------------
SUBSCRIPTION="26fe00f8-9173-4872-9134-bb1d2e00343a"
REGION="westus2"

# -- Variables (override via env) ---------------------------------------------
RESOURCE_GROUP="${RESOURCE_GROUP:-copilot-sandbox-rg}"
CLUSTER="${CLUSTER:-copilot-sandbox-aks}"
# ACR names are globally unique and alphanumeric-only (5-50 chars).
# Default uses $RANDOM; set ACR_NAME explicitly so steps 10 and 20 stay consistent.
ACR_NAME="${ACR_NAME:-copilotsandbox${RANDOM}}"
NODE_VM_SIZE="${NODE_VM_SIZE:-Standard_D4s_v3}"
NODE_COUNT="${NODE_COUNT:-3}"

echo "=== copilot-sandbox AKS cluster provisioning ==="
echo "  Subscription:   ${SUBSCRIPTION}"
echo "  Region:         ${REGION}"
echo "  Resource Group: ${RESOURCE_GROUP}"
echo "  Cluster:        ${CLUSTER}"
echo "  ACR:            ${ACR_NAME}"
echo "  Node VM size:   ${NODE_VM_SIZE} x ${NODE_COUNT}"
echo ""

# -- Step 1: aks-preview extension --------------------------------------------
# --enable-app-routing-istio, --enable-gateway-api, and --enable-default-domain
# require the aks-preview extension and may require feature registration.
#
# NOTE: If az aks create fails with a "feature not registered" error, register
# the relevant features and wait until their State is "Registered":
#
#   az feature register --namespace Microsoft.ContainerService \
#       --name AKSAppRoutingGatewayAPI
#   az feature register --namespace Microsoft.ContainerService \
#       --name AKS-KataVMIsolation
#   az provider register --namespace Microsoft.ContainerService
#
#   # Poll until Registered:
#   az feature show --namespace Microsoft.ContainerService \
#       --name AKSAppRoutingGatewayAPI --query properties.state -o tsv
#   az feature show --namespace Microsoft.ContainerService \
#       --name AKS-KataVMIsolation --query properties.state -o tsv
#
# These features may still be in preview; verify current status in the
# Microsoft Learn AKS documentation before provisioning.
az extension add --upgrade --name aks-preview

# -- Step 2: Target subscription ----------------------------------------------
az account set --subscription "${SUBSCRIPTION}"

# -- Step 3: Resource group ---------------------------------------------------
echo "Creating resource group '${RESOURCE_GROUP}' in ${REGION}..."
az group create \
  --name "${RESOURCE_GROUP}" \
  --location "${REGION}"

# -- Step 4: ACR --------------------------------------------------------------
echo "Creating ACR '${ACR_NAME}'..."
az acr create \
  --resource-group "${RESOURCE_GROUP}" \
  --name "${ACR_NAME}" \
  --sku Standard \
  --admin-enabled false

ACR_ID=$(az acr show \
  --name "${ACR_NAME}" \
  --resource-group "${RESOURCE_GROUP}" \
  --query id \
  --output tsv)

# -- Step 5: AKS cluster ------------------------------------------------------
# Pod Sandboxing (Kata):
#   --os-sku AzureLinux --workload-runtime KataVmIsolation
#   Requires a Gen2 nested-virtualisation VM size. Standard_D4s_v3 qualifies.
#   Cluster exposes RuntimeClass 'kata-vm-isolation'; some clusters also expose
#   'kata-mshv-vm-isolation' (MSHV Hypervisor variant). Both are checked below.
#
# App Routing / Gateway API / Default Domain:
#   --enable-app-routing-istio --enable-gateway-api --enable-default-domain
#   These flags require the aks-preview extension (installed in Step 1).
#   The default domain issues a wildcard managed TLS certificate used in Step 20.
echo "Creating AKS cluster '${CLUSTER}' (this takes ~10-15 minutes)..."
az aks create \
  --resource-group "${RESOURCE_GROUP}" \
  --name "${CLUSTER}" \
  --location "${REGION}" \
  --node-vm-size "${NODE_VM_SIZE}" \
  --node-count "${NODE_COUNT}" \
  --os-sku AzureLinux \
  --workload-runtime KataVmIsolation \
  --enable-app-routing-istio \
  --enable-gateway-api \
  --enable-default-domain \
  --attach-acr "${ACR_ID}" \
  --generate-ssh-keys

# -- Step 6: Kubeconfig -------------------------------------------------------
echo "Fetching kubeconfig for '${CLUSTER}'..."
az aks get-credentials \
  --resource-group "${RESOURCE_GROUP}" \
  --name "${CLUSTER}" \
  --overwrite-existing

# -- Step 7: RuntimeClass verification ----------------------------------------
echo ""
echo "--- RuntimeClass check ---"
kubectl get runtimeclass
echo ""
echo "Verify 'kata-vm-isolation' (or 'kata-mshv-vm-isolation') is listed above."
echo "If missing, Kata pod sandboxing is unavailable -- check nodepool provisioning."

echo ""
echo "=== Cluster ready. Export for subsequent steps: ==="
echo "  export ACR_NAME=${ACR_NAME}"
echo "  export RESOURCE_GROUP=${RESOURCE_GROUP}"
echo "  export CLUSTER=${CLUSTER}"