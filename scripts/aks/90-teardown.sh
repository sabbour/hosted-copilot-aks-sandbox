#!/usr/bin/env bash
# 90-teardown.sh -- DESTRUCTIVE: delete the copilot-sandbox resource group and
# ALL resources within it (AKS cluster, ACR, networking, etc.).
#
# Requires explicit confirmation unless --yes is passed.
#
# Usage:
#   bash scripts/aks/90-teardown.sh           # interactive -- prompts for 'yes'
#   bash scripts/aks/90-teardown.sh --yes     # bypass confirmation (CI / explicit intent)

set -euo pipefail

# -- Fixed parameters ---------------------------------------------------------
SUBSCRIPTION="26fe00f8-9173-4872-9134-bb1d2e00343a"

# -- Variables ----------------------------------------------------------------
RESOURCE_GROUP="${RESOURCE_GROUP:-copilot-sandbox-rg}"

# -- Confirmation guard -------------------------------------------------------
BYPASS_CONFIRM=false
for arg in "$@"; do
  [[ "${arg}" == "--yes" ]] && BYPASS_CONFIRM=true
done

if [[ "${BYPASS_CONFIRM}" != "true" ]]; then
  echo "WARNING: This will PERMANENTLY DELETE resource group '${RESOURCE_GROUP}'"
  echo "and ALL resources within it:"
  echo "  * AKS cluster (copilot-sandbox-aks or \$CLUSTER)"
  echo "  * ACR and all pushed images"
  echo "  * Associated networking, managed identities, and disks"
  echo ""
  echo "This action is IRREVERSIBLE."
  echo ""
  read -rp "Type 'yes' to confirm deletion: " CONFIRM
  if [[ "${CONFIRM}" != "yes" ]]; then
    echo "Aborted. No resources were deleted."
    exit 0
  fi
fi

# -- Teardown -----------------------------------------------------------------
az account set --subscription "${SUBSCRIPTION}"

echo ""
echo "Deleting resource group '${RESOURCE_GROUP}' (async -- returns immediately)..."
az group delete \
  --name "${RESOURCE_GROUP}" \
  --yes \
  --no-wait

echo ""
echo "Deletion initiated. Monitor progress with:"
echo "  az group show --name ${RESOURCE_GROUP} --query provisioningState --output tsv"
echo ""
echo "Or wait synchronously (may take 10-20 minutes):"
echo "  az group wait --name ${RESOURCE_GROUP} --deleted"