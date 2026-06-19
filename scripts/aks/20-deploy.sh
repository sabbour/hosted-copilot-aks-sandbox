#!/usr/bin/env bash
# 20-deploy.sh -- Deploy copilot-sandbox to AKS (Option B: AKS).
#
# Applies the k8s/aks/ manifests authored by Livingston after substituting the
# five placeholder tokens defined in the Placeholder Contract:
#
#   ${HOST}                --> copilot.<managed-domain>  (derived from the cert)
#   ${ACR_LOGIN_SERVER}    --> <ACR_NAME>.azurecr.io
#   ${IMAGE_TAG}           --> $IMAGE_TAG   (shim image only)
#   ${SESSION_IMAGE_TAG}   --> $SESSION_IMAGE_TAG   (copilot-session image only)
#   ${ROUTER_IMAGE_TAG}    --> $ROUTER_IMAGE_TAG   (sandbox-router image only)
#
# 'envsubst' replaces ONLY those five tokens; all other '$'-prefixed strings
# in the manifests (e.g. Kubernetes env var references) are left untouched.
#
# Requires: kubectl (pointed at the AKS cluster from 00-create-cluster.sh),
#           envsubst (apt install gettext / brew install gettext).
# Run from the REPO ROOT.
#
# Usage:
#   export ACR_NAME=<name>   IMAGE_TAG=aks3   SESSION_IMAGE_TAG=aks1   ROUTER_IMAGE_TAG=aks1
#   bash scripts/aks/20-deploy.sh

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# -- Fixed parameters ---------------------------------------------------------
SUBSCRIPTION="26fe00f8-9173-4872-9134-bb1d2e00343a"
NAMESPACE="copilot-sandbox"

# -- Variables ----------------------------------------------------------------
CLUSTER="${CLUSTER:-copilot-sandbox-aks}"
ACR_NAME="${ACR_NAME:?ACR_NAME must be set. Export it from the output of 00-create-cluster.sh.}"
IMAGE_TAG="${IMAGE_TAG:-aks37}"
# SESSION_IMAGE_TAG pins the copilot-session image independently of the shim tag.
# Pinned to the current production session image so a redeploy from source reproduces
# the live cluster state (override by exporting SESSION_IMAGE_TAG before running).
SESSION_IMAGE_TAG="${SESSION_IMAGE_TAG:-aks13}"
# ROUTER_IMAGE_TAG pins the sandbox-router image independently of IMAGE_TAG.
# The router image is vendored/stable and built rarely; aks1 is the only tag in ACR.
# Override by exporting ROUTER_IMAGE_TAG before running.
ROUTER_IMAGE_TAG="${ROUTER_IMAGE_TAG:-aks1}"

# Rendered manifests land here; cleaned up on exit (success or failure).
RENDERED_DIR="${SCRIPT_DIR}/.rendered"
trap 'rm -rf "${RENDERED_DIR}"' EXIT

# -- Export substitution variables --------------------------------------------
# HOST is set after the DefaultDomainCertificate is ready (Step 3 below).
export IMAGE_TAG
export SESSION_IMAGE_TAG
export ROUTER_IMAGE_TAG
export ACR_LOGIN_SERVER="${ACR_NAME}.azurecr.io"

echo "=== copilot-sandbox AKS deployment ==="
echo "  kubectl context: $(kubectl config current-context)"
echo "  Namespace:       ${NAMESPACE}"
echo "  ACR:             ${ACR_LOGIN_SERVER}"
echo "  Image tag:       ${IMAGE_TAG}"
echo "  Session tag:     ${SESSION_IMAGE_TAG}"
echo "  Router tag:      ${ROUTER_IMAGE_TAG}"
echo ""

# -- Pre-flight checks --------------------------------------------------------
if [[ ! -f "k8s/aks/defaultdomaincertificate.yaml" ]]; then
  echo "ERROR: k8s/aks/defaultdomaincertificate.yaml not found."
  echo "Ensure Livingston's AKS manifests are present in k8s/aks/ before deploying."
  exit 1
fi

if ! command -v envsubst &>/dev/null; then
  echo "ERROR: envsubst not found. Install via: apt install gettext  or  brew install gettext"
  exit 1
fi

# -- Step 1: Namespace --------------------------------------------------------
echo "Ensuring namespace '${NAMESPACE}' exists..."
kubectl create namespace "${NAMESPACE}" --dry-run=client --output yaml | kubectl apply -f -

# -- Step 2: DefaultDomainCertificate -----------------------------------------
# Applied directly -- no placeholder substitution needed for this resource.
echo "Applying DefaultDomainCertificate..."
kubectl apply -f k8s/aks/defaultdomaincertificate.yaml

echo "Waiting for DefaultDomainCertificate 'cert' to become Available (up to 5 min)..."
kubectl wait \
  --for=condition=Available \
  defaultdomaincertificate/cert \
  --namespace "${NAMESPACE}" \
  --timeout=300s

# -- Step 3: Compute managed domain + ingress host ----------------------------
DOMAIN=$(kubectl get defaultdomaincertificate cert \
  --namespace "${NAMESPACE}" \
  --output jsonpath='{.status.domain}')

# Strip the leading '*.' wildcard (*.foo.azureaksapps.io --> foo.azureaksapps.io),
# then prepend 'copilot.' to form the per-service FQDN.
export HOST="copilot.${DOMAIN#\*.}"

echo "  Managed domain: ${DOMAIN}"
echo "  Ingress host:   ${HOST}"

# -- Step 4: Render manifests via envsubst ------------------------------------
# Only ${HOST}, ${ACR_LOGIN_SERVER}, ${IMAGE_TAG}, ${SESSION_IMAGE_TAG}, and
# ${ROUTER_IMAGE_TAG} are substituted. ${SESSION_IMAGE_TAG} is used only by
# sandbox-template-kata.yaml; ${ROUTER_IMAGE_TAG} is used only by sandbox-router.yaml.
# All other variable references in the YAML (e.g. Kubernetes env vars) are
# left exactly as-is by the explicit variable list passed to envsubst.
rm -rf "${RENDERED_DIR}"
mkdir -p "${RENDERED_DIR}"

shopt -s nullglob
yaml_files=(k8s/aks/*.yaml)
shopt -u nullglob

if [[ ${#yaml_files[@]} -eq 0 ]]; then
  echo "ERROR: No YAML manifests found in k8s/aks/. Ensure Livingston's manifests exist."
  exit 1
fi

echo ""
echo "Rendering manifests into ${RENDERED_DIR}/ ..."
# The glob below renders EVERY k8s/aks/*.yaml, which now includes:
#   - admin-route.yaml  : HTTPRoute exposing /admin/* (admin UI + API) on the Gateway
#   - admin-secret.yaml : the filled-in ADMIN_TOKEN secret, IF present (gitignored;
#                         created from admin-secret.yaml.template). The *.yaml.template
#                         file is NOT matched by the glob, so it is never applied.
# If admin-secret.yaml is absent the shim still starts (ADMIN_TOKEN secretKeyRef is
# optional:true); /admin/* API routes return 401 until the secret is created.
for yaml_file in "${yaml_files[@]}"; do
  fname="$(basename "${yaml_file}")"
  # defaultdomaincertificate.yaml was already applied above; skip it here.
  [[ "${fname}" == "defaultdomaincertificate.yaml" ]] && continue
  # networkpolicy-egress-pinned.yaml requires __APISERVER_CIDR__ to be filled
  # manually before applying (post-bring-up tightening step — see file header).
  # It is NOT part of the automated bring-up; apply it separately after validation.
  [[ "${fname}" == "networkpolicy-egress-pinned.yaml" ]] && continue
  envsubst '${HOST} ${ACR_LOGIN_SERVER} ${IMAGE_TAG} ${SESSION_IMAGE_TAG} ${ROUTER_IMAGE_TAG}' \
    < "${yaml_file}" > "${RENDERED_DIR}/${fname}"
  echo "  rendered: ${fname}"
done

# -- Step 5: Apply rendered manifests -----------------------------------------
echo ""
echo "Applying rendered manifests..."
for rendered_file in "${RENDERED_DIR}"/*.yaml; do
  fname="$(basename "${rendered_file}")"
  # SandboxTemplate MUST use server-side apply to preserve volumeMounts and all
  # other fields a merge/strategic-merge patch would silently wipe.
  if [[ "${fname}" == "sandbox-template-kata.yaml" ]]; then
    kubectl apply --server-side --force-conflicts -f "${rendered_file}"
    echo "  [server-side] ${fname}"
  else
    kubectl apply -f "${rendered_file}"
    echo "  [applied]     ${fname}"
  fi
done

# -- Step 6: Cycle the warm pool to enforce image parity ----------------------
# The agent-sandbox controller has no rolling-update mechanism. When the
# SandboxTemplate image changes, existing warm pods retain the old image until
# they are deleted. This step detects any mismatch and forces a clean cycle:
#
#   1. Identify pods whose image does NOT match the target SESSION_IMAGE_TAG.
#   2. Delete all SandboxClaims (stale claims keep adopted pods alive indefinitely).
#   3. Delete the SandboxWarmPool (flushes the controller's pod-hash cache).
#   4. Re-apply the SandboxTemplate (server-side, belt-and-suspenders).
#   5. Recreate the SandboxWarmPool.
#   6. Wait for warm pods to reach Running with the correct image.
#   7. Hard-fail if image parity is not achieved within the timeout.
#
# This runs on every deploy. When the image has NOT changed the mismatch check
# finds nothing and the function exits in ~1 second (no disruption).

EXPECTED_SESSION_IMAGE="${ACR_LOGIN_SERVER}/copilot-session:${SESSION_IMAGE_TAG}"

cycle_warm_pool() {
  echo ""
  echo "--- Warm pool image parity check ---"
  echo "  Expected: ${EXPECTED_SESSION_IMAGE}"

  # Collect pods with a mismatched image (running on any tag != SESSION_IMAGE_TAG).
  mapfile -t stale_pods < <(
    kubectl get pods -n "${NAMESPACE}" -l app=copilot-sandbox \
      -o jsonpath='{range .items[*]}{.metadata.name} {.spec.containers[0].image}{"\n"}{end}' \
      2>/dev/null \
      | awk -v expected="${EXPECTED_SESSION_IMAGE}" '$2 != expected {print $1}'
  )

  if [[ ${#stale_pods[@]} -eq 0 ]]; then
    echo "  [OK] All warm pods are on ${SESSION_IMAGE_TAG}. No cycle needed."
    return 0
  fi

  echo "  [!] ${#stale_pods[@]} stale pod(s) detected on wrong image tag:"
  for p in "${stale_pods[@]}"; do
    img=$(kubectl get pod "${p}" -n "${NAMESPACE}" \
      -o jsonpath='{.spec.containers[0].image}' 2>/dev/null || echo "unknown")
    echo "      ${p}  (${img})"
  done

  echo ""
  echo "  Cycling warm pool to enforce image parity..."

  # Step A: delete all SandboxClaims so adopted pods have no owner keeping them alive.
  echo "  [A] Deleting all SandboxClaims..."
  kubectl delete sandboxclaim -n "${NAMESPACE}" --all --ignore-not-found 2>&1 | sed 's/^/      /'

  # Step B: delete the SandboxWarmPool so the controller resets its pod-hash.
  echo "  [B] Deleting SandboxWarmPool..."
  kubectl delete sandboxwarmpool copilot-session -n "${NAMESPACE}" --ignore-not-found 2>&1 | sed 's/^/      /'

  # Step C: delete any residual warm pods (adopted orphans not caught above).
  echo "  [C] Deleting residual warm pods..."
  kubectl delete pods -n "${NAMESPACE}" -l app=copilot-sandbox --ignore-not-found 2>&1 | sed 's/^/      /'

  # Step D: re-apply the SandboxTemplate (server-side) as belt-and-suspenders.
  echo "  [D] Re-applying SandboxTemplate (server-side)..."
  kubectl apply --server-side --force-conflicts \
    -f "${RENDERED_DIR}/sandbox-template-kata.yaml" 2>&1 | sed 's/^/      /'

  # Step E: recreate the SandboxWarmPool from the rendered manifest.
  echo "  [E] Recreating SandboxWarmPool..."
  if [[ -f "${RENDERED_DIR}/sandbox-warmpool.yaml" ]]; then
    kubectl apply -f "${RENDERED_DIR}/sandbox-warmpool.yaml" 2>&1 | sed 's/^/      /'
  else
    # Fall back to the non-AKS warmpool yaml (base k8s/ dir).
    kubectl apply -f k8s/sandbox-warmpool.yaml 2>&1 | sed 's/^/      /'
  fi

  # Step F: wait for pods to reach Running with the correct image (up to 4 min).
  echo "  [F] Waiting for warm pods on ${SESSION_IMAGE_TAG} to be Running (up to 4 min)..."
  local deadline=$(( $(date +%s) + 240 ))
  while true; do
    # Count pods on the correct image that are in Running phase.
    ready_count=$(
      kubectl get pods -n "${NAMESPACE}" -l app=copilot-sandbox \
        -o jsonpath='{range .items[*]}{.status.phase} {.spec.containers[0].image}{"\n"}{end}' \
        2>/dev/null \
        | awk -v expected="${EXPECTED_SESSION_IMAGE}" \
            '$1=="Running" && $2==expected {count++} END {print count+0}'
    )
    if [[ "${ready_count}" -gt 0 ]]; then
      echo "  [OK] ${ready_count} warm pod(s) Running on ${SESSION_IMAGE_TAG}."
      break
    fi
    if [[ $(date +%s) -ge ${deadline} ]]; then
      echo "  [ERROR] Timed out waiting for warm pods on ${SESSION_IMAGE_TAG}."
      echo "  Check: kubectl get pods -n ${NAMESPACE} -l app=copilot-sandbox"
      exit 1
    fi
    sleep 5
    printf "."
  done

  # Step G: final parity verification — fail loudly if any pod is still stale.
  echo "  [G] Final image parity verification..."
  mapfile -t still_stale < <(
    kubectl get pods -n "${NAMESPACE}" -l app=copilot-sandbox \
      -o jsonpath='{range .items[*]}{.metadata.name} {.spec.containers[0].image}{"\n"}{end}' \
      2>/dev/null \
      | awk -v expected="${EXPECTED_SESSION_IMAGE}" '$2 != expected {print $1}'
  )
  if [[ ${#still_stale[@]} -gt 0 ]]; then
    echo "  [ERROR] Image mismatch after cycle. Still stale:"
    for p in "${still_stale[@]}"; do
      echo "      ${p}"
    done
    exit 1
  fi
  echo "  [OK] All warm pods confirmed on ${SESSION_IMAGE_TAG}."
}

cycle_warm_pool

# -- Step 7: Wait for gateway -------------------------------------------------
echo ""
echo "Waiting for gateway/copilot-aks-gateway to become Programmed (up to 3 min)..."
kubectl wait \
  --for=condition=Programmed \
  gateway/copilot-aks-gateway \
  --namespace "${NAMESPACE}" \
  --timeout=180s

GATEWAY_IP=$(kubectl get gateway copilot-aks-gateway \
  --namespace "${NAMESPACE}" \
  --output jsonpath='{.status.addresses[0].value}')

# -- Step 8: Kata RuntimeClass verification -----------------------------------
echo ""
echo "--- RuntimeClass check ---"
if kubectl get runtimeclass kata-vm-isolation &>/dev/null; then
  echo "  [OK] kata-vm-isolation present -- Kata pod sandboxing active."
elif kubectl get runtimeclass kata-mshv-vm-isolation &>/dev/null; then
  echo "  [OK] kata-mshv-vm-isolation present (MSHV Hypervisor variant)."
  echo "  WARN: Verify k8s/aks manifests reference the correct runtimeClassName."
else
  echo "  WARN: Neither 'kata-vm-isolation' nor 'kata-mshv-vm-isolation' found."
  echo "  Run: kubectl get runtimeclass"
  echo "  Kata sandboxing may not be active; check that --workload-runtime"
  echo "  KataVmIsolation was applied on a Gen2 nested-virt node size."
fi

# -- Final output -------------------------------------------------------------
echo ""
echo "======================================================"
echo " DEPLOYMENT COMPLETE"
echo "======================================================"
echo ""
echo "  COPILOT_MC_BASE_URL=https://${HOST}/agents"
echo "  Gateway address:    ${GATEWAY_IP}"
echo ""
echo "  Admin UI:           https://${HOST}/admin/  (gated by ADMIN_TOKEN secret)"
echo "    Create the secret first: cp k8s/aks/admin-secret.yaml.template k8s/aks/admin-secret.yaml"
echo "    then set ADMIN_TOKEN and: kubectl apply -f k8s/aks/admin-secret.yaml ; kubectl -n ${NAMESPACE} rollout restart deploy/copilot-shim"
echo ""
echo "  Next step:"
echo "    export COPILOT_MC_BASE_URL=\"https://${HOST}/agents\""
echo "    gh copilot -- --experimental --cloud"
echo ""
echo "  NOTE: The '--cloud' flag enforces auth and remote-session gates BEFORE pod"
echo "  allocation -- the same auth-gate behaviour as the k3d path applies here."
echo "  Ensure the Copilot CLI is authenticated before invoking."
echo ""
echo "  SECURITY: The shim Mission Control API is publicly reachable at:"
echo "    https://${HOST}/agents"
echo "  See the AKS security notes in the deployment doc before exposing to the"
echo "  internet. The shim must require authentication; the sandbox router must"
echo "  remain internal to the cluster."
echo "======================================================"