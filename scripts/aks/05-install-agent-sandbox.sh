#!/usr/bin/env bash
# 05-install-agent-sandbox.sh -- Install agent-sandbox controller + shared base resources.
#
# Idempotent: safe to re-run. Uses `kubectl apply` throughout; existing resources are
# updated in-place. No ordering guards beyond the controller install (CRDs must exist
# before extensions.yaml and the CRD-consuming base resources are applied).
#
# Installs (in order):
#   1. agent-sandbox v0.4.6 core  -- CRDs + controller (namespace agent-sandbox-system)
#   2. agent-sandbox v0.4.6 ext   -- SandboxTemplate/SandboxClaim/SandboxWarmPool CRDs +
#                                     extensions controller (MUST apply AFTER core)
#   3. copilot-sandbox namespace  -- with PSS `restricted` labels (namespace.yaml)
#   4. Shared RBAC                -- sandbox-pod-sa, shim-sa + raw-pod Role (rbac.yaml)
#   5. Shim CRD RBAC              -- shim-sandbox-manager Role + binding (shim-rbac.yaml)
#   6. shim-config ConfigMap      -- pod-template.yaml (shim-config.yaml)
#   7. sandbox-router             -- Namespace + Service + Deployment (k8s/aks/sandbox-router.yaml)
#                                     image pulled from ACR; ${ACR_LOGIN_SERVER}+${IMAGE_TAG} required
#   8. SandboxWarmPool            -- copilot-session pool, replicas=2 (sandbox-warmpool.yaml)
#                                     CRD must exist (step 2) before applying
#
# Apply order for a complete AKS bring-up:
#   00-create-cluster.sh  --> 05-install-agent-sandbox.sh --> 10-build-push-images.sh --> 20-deploy.sh
#
# The SandboxTemplate (sandbox-template-kata.yaml, references ACR images) is applied by
# 20-deploy.sh (needs envsubst for ${ACR_LOGIN_SERVER} + ${IMAGE_TAG}). The SandboxWarmPool
# here references the template by name; the pool controller reconciles (starts stamping pods)
# once 20-deploy.sh applies the template. Both the warmpool and the template must exist
# together before warm pods are created.
#
# Requires: kubectl pointed at copilot-sandbox-aks, envsubst (gettext),
#           ACR_NAME and IMAGE_TAG exported.
# Run from the REPO ROOT.
#
# Usage:
#   export ACR_NAME=copilotsbxsab0618   IMAGE_TAG=aks1
#   bash scripts/aks/05-install-agent-sandbox.sh

set -euo pipefail

AGENT_SANDBOX_VERSION="v0.4.6"
AGENT_SANDBOX_BASE="https://github.com/kubernetes-sigs/agent-sandbox/releases/download/${AGENT_SANDBOX_VERSION}"

# -- Variables (same pattern as 20-deploy.sh) ---------------------------------
ACR_NAME="${ACR_NAME:?ACR_NAME must be set. Export it from 00-create-cluster.sh output.}"
IMAGE_TAG="${IMAGE_TAG:-aks1}"
export ACR_LOGIN_SERVER="${ACR_NAME}.azurecr.io"
export IMAGE_TAG

echo "=== agent-sandbox + base resources install ==="
echo "  kubectl context: $(kubectl config current-context)"
echo "  agent-sandbox:   ${AGENT_SANDBOX_VERSION}"
echo "  ACR:             ${ACR_LOGIN_SERVER}"
echo "  Image tag:       ${IMAGE_TAG}"
echo ""

# -- Step 1: agent-sandbox CORE (CRDs + controller) ---------------------------
# MUST apply before extensions.yaml (extensions build on the core CRDs).
echo "--- Step 1: agent-sandbox core (${AGENT_SANDBOX_VERSION}) ---"
kubectl apply -f "${AGENT_SANDBOX_BASE}/manifest.yaml"

echo "  Waiting for agent-sandbox-controller to be available..."
kubectl rollout status deployment/agent-sandbox-controller \
  -n agent-sandbox-system \
  --timeout=120s

echo "  [OK] Core controller running."
echo ""

# -- Step 2: agent-sandbox EXTENSIONS (SandboxTemplate/Claim/WarmPool CRDs) --
# MUST apply AFTER step 1 (depends on core types).
echo "--- Step 2: agent-sandbox extensions (${AGENT_SANDBOX_VERSION}) ---"
kubectl apply -f "${AGENT_SANDBOX_BASE}/extensions.yaml"

echo "  Waiting for extensions controller to be available..."
kubectl rollout status deployment/agent-sandbox-extensions-controller \
  -n agent-sandbox-system \
  --timeout=120s

# Verify all 4 expected CRDs are present.
echo "  Verifying agents.x-k8s.io CRDs..."
for crd in \
  sandboxes.agents.x-k8s.io \
  sandboxclaims.extensions.agents.x-k8s.io \
  sandboxtemplates.extensions.agents.x-k8s.io \
  sandboxwarmpools.extensions.agents.x-k8s.io; do
  kubectl get crd "${crd}" -o name >/dev/null
  echo "    [OK] ${crd}"
done
echo ""

# -- Step 3: copilot-sandbox namespace (PSS restricted) -----------------------
echo "--- Step 3: copilot-sandbox namespace (PSS restricted) ---"
kubectl apply -f k8s/namespace.yaml
echo "  [OK] Namespace copilot-sandbox with restricted PSS labels."
echo ""

# -- Step 4: Shared RBAC (sandbox-pod-sa, shim-sa, raw-pod Role) -------------
echo "--- Step 4: Shared RBAC (rbac.yaml) ---"
kubectl apply -f k8s/rbac.yaml
echo "  [OK] sandbox-pod-sa, shim-sa, shim-pod-manager applied."
echo ""

# -- Step 5: Shim CRD RBAC (shim-sandbox-manager Role) -----------------------
echo "--- Step 5: Shim CRD RBAC (shim-rbac.yaml) ---"
kubectl apply -f k8s/shim-rbac.yaml
echo "  [OK] shim-sandbox-manager Role + RoleBinding applied."
echo ""

# -- Step 6: shim-config ConfigMap (pod-template.yaml) -----------------------
echo "--- Step 6: shim-config ConfigMap ---"
kubectl apply -f k8s/shim-config.yaml
echo "  [OK] shim-config ConfigMap applied."
echo ""

# -- Step 7: sandbox-router (Namespace + Service + Deployment) ----------------
# Image requires ACR_LOGIN_SERVER + IMAGE_TAG substitution via envsubst.
echo "--- Step 7: sandbox-router deployment ---"
if ! command -v envsubst &>/dev/null; then
  echo "ERROR: envsubst not found. Install via: apt install gettext  or  brew install gettext"
  exit 1
fi
envsubst '${ACR_LOGIN_SERVER} ${IMAGE_TAG}' \
  < k8s/aks/sandbox-router.yaml \
  | kubectl apply -f -

echo "  Waiting for sandbox-router to be available..."
kubectl rollout status deployment/sandbox-router-deployment \
  -n sandbox-router \
  --timeout=120s
echo "  [OK] sandbox-router running."
echo ""

# -- Step 8: SandboxWarmPool (requires ext CRD from step 2) ------------------
# The pool references SandboxTemplate `copilot-session` by name. The template is
# applied by 20-deploy.sh (needs envsubst for ACR image). The pool controller will
# start stamping pods once both the pool and template are present.
echo "--- Step 8: SandboxWarmPool ---"
kubectl apply -f k8s/sandbox-warmpool.yaml
echo "  [OK] SandboxWarmPool applied (pods stamp after 20-deploy.sh applies the template)."
echo ""

# -- Summary ------------------------------------------------------------------
echo "======================================================"
echo " INSTALL COMPLETE"
echo "======================================================"
echo ""
echo "  agent-sandbox ${AGENT_SANDBOX_VERSION} controller: Running"
echo "  Shared base resources: Applied"
echo "  sandbox-router: Running"
echo "  SandboxWarmPool: Applied (warm pods start after 20-deploy.sh)"
echo ""
echo "  Next step:"
echo "    bash scripts/aks/10-build-push-images.sh   # if images not yet in ACR"
echo "    bash scripts/aks/20-deploy.sh              # applies template + shim + gateway"
echo "======================================================"
