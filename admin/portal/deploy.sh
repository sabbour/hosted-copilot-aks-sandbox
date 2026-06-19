#!/usr/bin/env bash
set -euo pipefail

#-------------------------------------------------------
# Deploy to Azure Static Web Apps
#
# Prerequisites:
#   - Azure CLI (az) installed and logged in
#   - SWA CLI: npm install -g @azure/static-web-apps-cli
#
# Usage:
#   ./deploy.sh                          # Deploy using existing SWA_DEPLOYMENT_TOKEN env var
#   ./deploy.sh <deployment-token>       # Deploy with token passed as argument
#   ./deploy.sh --create <rg> <name> <location>  # Create a new Static Web App and deploy
#-------------------------------------------------------

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# --- Create mode ---
if [[ "${1:-}" == "--create" ]]; then
  RESOURCE_GROUP="${2:?Usage: $0 --create <resource-group> <app-name> <location>}"
  APP_NAME="${3:?Usage: $0 --create <resource-group> <app-name> <location>}"
  LOCATION="${4:-eastus2}"

  echo "==> Creating resource group '$RESOURCE_GROUP' in '$LOCATION'..."
  az group create --name "$RESOURCE_GROUP" --location "$LOCATION" --output none

  echo "==> Creating Static Web App '$APP_NAME'..."
  az staticwebapp create \
    --name "$APP_NAME" \
    --resource-group "$RESOURCE_GROUP" \
    --location "$LOCATION" \
    --sku Free \
    --output none

  echo "==> Retrieving deployment token..."
  DEPLOYMENT_TOKEN="$(az staticwebapp secrets list \
    --name "$APP_NAME" \
    --resource-group "$RESOURCE_GROUP" \
    --query 'properties.apiKey' \
    --output tsv)"

  echo "==> Deploying app..."
  DEPLOY_TMP="$(mktemp -d)"
  (cd "$DEPLOY_TMP" && swa deploy "$APP_DIR" \
    --deployment-token "$DEPLOYMENT_TOKEN" \
    --env production)
  rm -rf "$DEPLOY_TMP"

  HOSTNAME="$(az staticwebapp show \
    --name "$APP_NAME" \
    --resource-group "$RESOURCE_GROUP" \
    --query 'defaultHostname' \
    --output tsv)"

  echo ""
  echo "Deployment complete!"
  echo "  URL: https://$HOSTNAME"
  exit 0
fi

# --- Deploy-only mode ---
DEPLOYMENT_TOKEN="${1:-${SWA_DEPLOYMENT_TOKEN:-}}"

if [[ -z "$DEPLOYMENT_TOKEN" ]]; then
  echo "Error: No deployment token provided."
  echo ""
  echo "Set the SWA_DEPLOYMENT_TOKEN environment variable, pass the token as an argument,"
  echo "or use --create mode to provision a new Static Web App:"
  echo ""
  echo "  export SWA_DEPLOYMENT_TOKEN=<token>"
  echo "  $0"
  echo ""
  echo "  $0 <deployment-token>"
  echo ""
  echo "  $0 --create <resource-group> <app-name> [location]"
  exit 1
fi

echo "==> Deploying to Azure Static Web Apps..."
DEPLOY_TMP="$(mktemp -d)"
(cd "$DEPLOY_TMP" && swa deploy "$APP_DIR" \
  --deployment-token "$DEPLOYMENT_TOKEN" \
  --env production)
rm -rf "$DEPLOY_TMP"

echo ""
echo "Deployment complete!"
