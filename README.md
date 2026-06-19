# hosted-copilot-aks-sandbox

**Run GitHub Copilot CLI cloud sessions on your own AKS cluster — Kata-isolated, self-managed, fully under your control.**

> ⚠️ **Experimental — proof of concept.** This project depends on the GitHub Copilot CLI's **undocumented and unstable** `--cloud --experimental` protocol, reconstructed by reverse-engineering. It is **not affiliated with, endorsed, or supported by GitHub**, may break without notice on any CLI update, and is **not production-ready**. Use at your own risk. See [Status and caveats](#status-and-caveats).

---

## TL;DR

- **What it is:** a Node.js shim + Kubernetes manifests that make the GitHub Copilot CLI's `--cloud --experimental` sandbox sessions run on **your own AKS cluster** instead of GitHub's hosted sandbox tier.
- **How it fits:** the shim speaks the same Copilot Mission Control wire protocol the CLI expects, translating every allocation and turn into [`kubernetes-sigs/agent-sandbox`](https://github.com/kubernetes-sigs/agent-sandbox) primitives (v0.4.6).
- **What runs inside:** each session is a **Kata VM–isolated** `CopilotSession` pod — a .NET process wrapping the Copilot SDK — pre-warmed in a pool so allocation is instant.
- **Security boundary:** the GitHub token is never stored in a pod env var or Kubernetes CR. It arrives via a single-use, claim-scoped HTTP `/bind` call after the pod is adopted, held in process memory only.
- **Who it is for:** platform teams and enterprises with data-residency, network-isolation, or custom-image requirements that the hosted sandbox tier cannot satisfy.
- **Runs on:** AKS with Pod Sandboxing (Kata, `--workload-runtime KataVmIsolation`) + the app-routing Istio Gateway API addon. A local [K3s alternative](#local-k3s-alternative) is also documented.

---

## Overview

GitHub Copilot's agent mode runs coding sessions in cloud-hosted sandboxes. The allocation and communication protocol is not publicly documented, and the compute runs on GitHub-managed infrastructure — leaving no supported way to redirect sandbox traffic to self-managed infrastructure.

This project fills that gap:

- **Data residency.** Every session pod runs in a Kubernetes namespace on a cluster you own, in the Azure region you choose. No user code, file content, or agent output leaves your cluster.
- **Custom images.** The `SandboxTemplate` CRD pins your `copilot-session` image. Swap in any base image, pre-install toolchains, mount secrets, or set egress rules that match your compliance posture.
- **Egress control.** NetworkPolicies + Kata VM boundaries enforce which outbound routes an agent session can reach. You manage the egress allow-list.
- **Self-managed compute.** Node size, pool size, and Kata VM overhead are your configuration. Scale up for parallel sessions; scale to zero between workdays.

---

## Architecture

The Copilot CLI talks to the shim as if it were the hosted Mission Control service. The shim translates every CLI call into Kubernetes agent-sandbox operations and routes turn traffic through the Gateway.

```mermaid
flowchart LR
    subgraph host["Developer Host"]
        cli["Copilot CLI<br/>--cloud --experimental<br/>COPILOT_MC_BASE_URL"]
    end

    subgraph acr["Azure Container Registry"]
        images["copilot-sandbox-shim<br/>copilot-session<br/>sandbox-router"]
    end

    subgraph aks["AKS Cluster"]
        subgraph gwlayer["Istio App-Routing Gateway"]
            gw["Gateway<br/>HTTPS, managed TLS"]
            shimroute["HTTPRoute<br/>PathPrefix /agents<br/>to copilot-shim:7777"]
            routerroute["HTTPRoute<br/>header X-Sandbox-ID<br/>to sandbox-router:8080"]
        end

        subgraph cns["ns copilot-sandbox"]
            shim["copilot-shim<br/>Mission Control API<br/>allocate, bind, proxy turns"]
            ctrl["agent-sandbox controller v0.4.6<br/>SandboxClaim adoption"]
            pool["SandboxWarmPool + SandboxTemplate<br/>env-less warm CopilotSession pods"]
            pod["CopilotSession pod<br/>Kata VM isolation<br/>/bind /message /events"]
        end

        subgraph rns["ns sandbox-router"]
            router["sandbox-router<br/>X-Sandbox-ID to pod DNS"]
        end

        subgraph adm["ns copilot-sandbox - admin"]
            adminui["Admin Portal<br/>/admin/ sessions, allowlist, audit"]
        end
    end

    cli -->|POST /agents/tasks| gw
    gw --> shimroute --> shim
    shim -->|create SandboxClaim| ctrl
    ctrl -->|adopt warm pod| pool --> pod
    shim -.->|POST /bind single-use token| pod
    shim -->|X-Sandbox-ID header| gw
    gw --> routerroute --> router
    router -->|pod DNS :8080| pod
    images -.->|pulled by nodes| pool
```

**Component legend:**

| Component | Namespace | Role |
|---|---|---|
| **Copilot CLI** | developer host | Sends `POST /agents/tasks`, polls `/events`, posts `/steer` |
| **Istio Gateway** | `kube-system` (app-routing) | TLS termination; routes `/agents/*` to shim, `X-Sandbox-ID` traffic to router |
| **copilot-shim** | `copilot-sandbox` | Node.js Mission Control API; allocates claims, mints bind tokens, proxies turns |
| **agent-sandbox controller** | `agent-sandbox-system` | Adopts a warm pod for each `SandboxClaim`; owns Pod/Service GC |
| **SandboxWarmPool + SandboxTemplate** | `copilot-sandbox` | Pre-warmed, env-less `copilot-session` pods; pool size = 2 by default |
| **CopilotSession pod** | `copilot-sandbox` | .NET Kata VM pod; serves `/bind`, `/message`, `/events` on `:8080` |
| **sandbox-router** | `sandbox-router` | Header-addressed reverse proxy; resolves `X-Sandbox-ID` to pod DNS |
| **Admin Portal** | `copilot-sandbox` | Static management UI served by the shim; gated by `ADMIN_TOKEN` |
| **ACR** | Azure | Stores the three built images; attached to the AKS cluster |

---

## Session lifecycle

```mermaid
sequenceDiagram
    autonumber
    participant CLI as Copilot CLI
    participant GW as Istio Gateway
    participant Shim as copilot-shim
    participant Ctrl as agent-sandbox controller
    participant Pod as CopilotSession pod
    participant Rtr as sandbox-router

    CLI->>GW: POST /agents/tasks (Bearer token, repo)
    GW->>Shim: PathPrefix /agents
    Shim->>Ctrl: Create SandboxClaim (warmpool, no spec.env)
    Ctrl->>Pod: Adopt warm pod, set podIPs
    Ctrl-->>Shim: Claim Ready - podIP + sandbox name
    Shim->>Pod: POST /bind :8080 (bind token + GitHub token + repo)
    Pod-->>Shim: 200 OK - bound, SDK initialised
    Shim-->>CLI: task id / resource_global_id

    loop events poll
        CLI->>GW: GET /agents/tasks/:id/events
        GW->>Shim: PathPrefix /agents
        Shim-->>CLI: events array
    end

    CLI->>GW: POST /agents/tasks/:id/steer (user message)
    GW->>Shim: PathPrefix /agents
    Shim->>GW: POST /message (X-Sandbox-ID, X-Sandbox-Port 8080)
    GW->>Rtr: header X-Sandbox-ID
    Rtr->>Pod: forward to pod DNS :8080
    Pod->>Pod: process turn, emit SDK events
    Shim->>GW: GET /events (X-Sandbox-ID)
    GW->>Rtr: header X-Sandbox-ID
    Rtr->>Pod: forward :8080
    Pod-->>Shim: events array

    CLI->>GW: POST /agents/tasks/:id/steer (type=abort)
    GW->>Shim: PathPrefix /agents
    Shim->>Ctrl: Delete SandboxClaim
    Ctrl->>Pod: GC pod, warm pool refills
```

Key design decisions:
- **No token in env/CR.** `spec.env` is hard-rejected by the v0.4.6 claim controller on the warm path. The GitHub token travels only over the direct `POST /bind` call and is held in process memory.
- **Single-use bind.** A second `/bind` call to an already-bound pod returns `409 Conflict`. One claim → one session → teardown.
- **Header-addressed routing.** Turn traffic (`/message`, `/events`) carries `X-Sandbox-ID` so the Gateway can route it to the sandbox-router without the shim maintaining a per-connection proxy.

---

## Repository layout

```
hosted-copilot-aks-sandbox/
├── shim/                    # Node.js Mission Control shim server (copilot-shim image)
├── copilot-sandbox/
│   └── CopilotSession/      # .NET Copilot SDK host — the in-pod agent runtime (copilot-session image)
├── k8s/                     # Base Kubernetes manifests (Gateway, NetworkPolicy, RBAC, warm pool)
│   └── aks/                 # AKS-specific overlays (Istio Gateway, managed-domain cert, shim deploy)
├── scripts/
│   └── aks/                 # Ordered provisioning scripts: 00 → 05 → 10 → 20
├── admin/                   # Manager portal — Fluent-style admin UI (separate nginx container)
│   └── portal/              # Static JS/CSS portal source
├── tools/
│   └── SessionProbe/        # CLI tool for probing and validating live shim endpoints
├── docs/                    # Architecture docs and design references (kept subset)
├── DESIGN.md                # Admin portal design spec
└── README.md                # This file
```

---

## Deploy to AKS — step by step

The scripts in `scripts/aks/` automate the steps below. The documented commands here are the source of truth; run them manually for full understanding or delegate to the scripts for speed.

### Prerequisites

```bash
# Azure CLI 2.80+ with the aks-preview extension (needed for --enable-default-domain)
az extension add --upgrade --name aks-preview

# Register the managed-default-domain preview feature (one-time per subscription)
# Pod Sandboxing (Kata) and Istio app-routing Gateway API are GA as of 2025/2026;
# only the default domain feature still requires registration.
az feature register --namespace Microsoft.ContainerService --name DefaultDomainPreview
az provider register --namespace Microsoft.ContainerService

# Poll until State = Registered
az feature show --namespace Microsoft.ContainerService --name DefaultDomainPreview \
  --query properties.state -o tsv

# Also needed: kubectl, envsubst (apt install gettext / brew install gettext), jq
```

Set your variables once for the whole session — every step below reuses them:

```bash
export RG=<your-resource-group>       # e.g. copilot-sandbox-rg
export LOCATION=westus2
export CLUSTER=<your-cluster-name>    # e.g. copilot-sandbox-aks
export ACR_NAME=<your-acr-name>       # globally unique, alphanumeric, 5–50 chars
export IMAGE_TAG=aks1
```

---

### Step A — Create resource group, ACR, and AKS cluster

```bash
# Sign in and target your subscription
az login
az account set --subscription <your-subscription-id>

# Resource group
az group create --name "$RG" --location "$LOCATION"

# Azure Container Registry (Standard, no admin login)
az acr create --resource-group "$RG" --name "$ACR_NAME" --sku Standard --admin-enabled false

ACR_ID=$(az acr show --name "$ACR_NAME" --resource-group "$RG" --query id --output tsv)

# AKS cluster — Kata VM isolation + Istio app-routing + Gateway API + managed domain
# Azure CNI Powered by Cilium enforces NetworkPolicies cluster-wide.
# Standard_D4s_v3 is the minimum Gen2 nested-virt size for Kata. Takes ~10-15 min.
az aks create \
  --resource-group "$RG" \
  --name "$CLUSTER" \
  --location "$LOCATION" \
  --node-vm-size Standard_D4s_v3 \
  --node-count 3 \
  --os-sku AzureLinux \
  --workload-runtime KataVmIsolation \
  --network-plugin azure \
  --network-plugin-mode overlay \
  --network-dataplane cilium \
  --network-policy cilium \
  --enable-app-routing-istio \
  --enable-gateway-api \
  --enable-default-domain \
  --attach-acr "$ACR_ID" \
  --generate-ssh-keys

# Pull kubeconfig
az aks get-credentials --resource-group "$RG" --name "$CLUSTER" --overwrite-existing

# Verify Kata RuntimeClass is present
kubectl get runtimeclass
# Expected: kata-vm-isolation (or kata-mshv-vm-isolation on MSHV-variant nodes)
```

> The script `scripts/aks/00-create-cluster.sh` wraps these exact commands.

---

### Step B — Install the agent-sandbox controller (v0.4.6)

The cluster ships only the Gateway API — the agent-sandbox CRDs and controller must be installed separately.

```bash
AS_BASE="https://github.com/kubernetes-sigs/agent-sandbox/releases/download/v0.4.6"

# Core CRDs + controller — MUST apply first
kubectl apply -f "${AS_BASE}/manifest.yaml"
kubectl rollout status deployment/agent-sandbox-controller -n agent-sandbox-system --timeout=120s

# Extensions CRDs (SandboxTemplate, SandboxClaim, SandboxWarmPool) — apply after core
kubectl apply -f "${AS_BASE}/extensions.yaml"
kubectl rollout status deployment/agent-sandbox-extensions-controller -n agent-sandbox-system --timeout=120s

# Verify all four CRDs are registered
kubectl get crd sandboxes.agents.x-k8s.io \
              sandboxclaims.extensions.agents.x-k8s.io \
              sandboxtemplates.extensions.agents.x-k8s.io \
              sandboxwarmpools.extensions.agents.x-k8s.io
```

---

### Step C — Apply base Kubernetes resources

Run from the repo root. These manifests are environment-independent (no image substitution needed).

```bash
# Namespace with Pod Security Standards (restricted profile)
kubectl apply -f k8s/namespace.yaml

# Service accounts and RBAC for the shim and session pods
kubectl apply -f k8s/rbac.yaml
kubectl apply -f k8s/shim-rbac.yaml

# ConfigMap carrying the pod template used by the shim's raw-pod fallback
kubectl apply -f k8s/shim-config.yaml

# SandboxWarmPool — declares 2 warm slots (pods stamp once the SandboxTemplate is applied)
kubectl apply -f k8s/sandbox-warmpool.yaml
```

---

### Step D — Build and push images to ACR

No local Docker daemon is required — `az acr build` runs the build on a managed ACR agent.

```bash
export ACR_LOGIN_SERVER="${ACR_NAME}.azurecr.io"

# Image 1: the Node.js Mission Control shim
az acr build \
  --registry "$ACR_NAME" --resource-group "$RG" \
  --image "copilot-sandbox-shim:${IMAGE_TAG}" \
  --file shim/Dockerfile shim/

# Image 2: the .NET CopilotSession in-pod runtime (multi-stage; no local dotnet publish needed)
az acr build \
  --registry "$ACR_NAME" --resource-group "$RG" \
  --image "copilot-session:${IMAGE_TAG}" \
  --file copilot-sandbox/CopilotSession/Dockerfile copilot-sandbox/CopilotSession/

# Image 3: the sandbox-router header-addressed proxy
az acr build \
  --registry "$ACR_NAME" --resource-group "$RG" \
  --image "sandbox-router:${IMAGE_TAG}" \
  --file scripts/sandbox-router/Dockerfile scripts/sandbox-router/
```

> The script `scripts/aks/10-build-push-images.sh` wraps these three builds.

---

### Step E — Deploy the sandbox-router and apply AKS manifests

```bash
# Sandbox-router (runs in ns sandbox-router, cross-namespace from copilot-sandbox)
envsubst '${ACR_LOGIN_SERVER} ${IMAGE_TAG}' \
  < k8s/aks/sandbox-router.yaml | kubectl apply -f -
kubectl rollout status deployment/sandbox-router-deployment -n sandbox-router --timeout=120s

# Apply the DefaultDomainCertificate and wait for it to become Available
kubectl apply -f k8s/aks/defaultdomaincertificate.yaml
kubectl wait --for=condition=Available defaultdomaincertificate/cert \
  -n copilot-sandbox --timeout=300s

# Derive the managed hostname (used in the Gateway and HTTPRoute host rules)
DOMAIN=$(kubectl get defaultdomaincertificate cert -n copilot-sandbox \
  --output jsonpath='{.status.domain}')
export HOST="copilot.${DOMAIN#\*.}"   # strips leading *. wildcard
echo "Ingress host: $HOST"

# Render and apply the remaining AKS manifests (Gateway, HTTPRoutes, shim deploy,
# SandboxTemplate, NetworkPolicies, admin route, allowlist ConfigMap)
for yaml in k8s/aks/*.yaml; do
  fname="$(basename "$yaml")"
  # Skip: already applied above; or requires manual __APISERVER_CIDR__ substitution
  [[ "$fname" == "defaultdomaincertificate.yaml" ]] && continue
  [[ "$fname" == "networkpolicy-egress-pinned.yaml" ]] && continue
  envsubst '${HOST} ${ACR_LOGIN_SERVER} ${IMAGE_TAG}' < "$yaml" | kubectl apply -f -
  echo "  applied: $fname"
done

# SandboxTemplate must be applied with server-side apply to preserve all fields
envsubst '${ACR_LOGIN_SERVER} ${IMAGE_TAG}' \
  < k8s/aks/sandbox-template-kata.yaml \
  | kubectl apply --server-side --force-conflicts -f -
```

> The script `scripts/aks/20-deploy.sh` wraps steps E and F together, including warm-pool image-parity checking and Gateway readiness polling.

---

### Step F — Verify the deployment

```bash
# All controllers and session pods should be Running
kubectl get pods -n agent-sandbox-system
kubectl get pods -n sandbox-router
kubectl get pods -n copilot-sandbox

# Warm session pods must show runtimeClassName=kata-vm-isolation
kubectl get pods -n copilot-sandbox \
  -o custom-columns=NAME:.metadata.name,RUNTIME:.spec.runtimeClassName

# Gateway must be Programmed with an external IP
kubectl get gateway copilot-aks-gateway -n copilot-sandbox

# Managed TLS cert must be Available
kubectl get defaultdomaincertificate cert -n copilot-sandbox
```

Expected: the `agent-sandbox-controller`, `sandbox-router`, and `copilot-shim` pods are `Running`; two `copilot-session` warm pods are `Running` with `runtimeClassName=kata-vm-isolation`; the certificate is `Available`; the Gateway is `Programmed` with an external IP.

---

### Step G — Point the Copilot CLI at your shim

The shim enforces GitHub identity auth (`GITHUB_TOKEN_AUTH=1`). The caller's bearer token is introspected via GitHub's `/user` API and checked against the `copilot-shim-allowlist` ConfigMap. To allow any verified GitHub user, set that ConfigMap value to an empty string and restart the shim.

```bash
# The managed hostname printed by 20-deploy.sh (or derived in Step E above)
export COPILOT_MC_BASE_URL="https://${HOST}/agents"

# Recommended: leave COPILOT_MC_ACCESS_TOKEN unset — the CLI forwards its own gho_ token
# Or set it explicitly:
export COPILOT_MC_ACCESS_TOKEN="$(gh auth token)"

# Quick auth check — no token → 401, valid allowlisted token → 200
curl -s -o /dev/null -w '%{http_code}\n' \
  -H "Authorization: Bearer $(gh auth token)" \
  "${COPILOT_MC_BASE_URL}/tasks"

# Launch a cloud session
gh copilot -- --experimental --cloud
```

On a successful allocation the CLI will confirm the session is ready. The shim creates a `SandboxClaim`, the controller binds a warm pod, `/bind` delivers the GitHub token and repo in-memory, and subsequent turns route through the gateway → sandbox-router → pod.

---

### Step H — Optional: Admin Portal

The shim serves a self-contained management portal at `/admin/` — list/kill live sessions, edit the user allowlist, inspect the rolling auth audit log, and view warm-pool counts.

```bash
# Generate a strong random admin token
ADMIN_TOKEN="$(openssl rand -hex 32)"

# Create the secret (never commit the filled-in file — it is gitignored)
cp k8s/aks/admin-secret.yaml.template k8s/aks/admin-secret.yaml
# Edit admin-secret.yaml and paste the token, then:
kubectl apply -f k8s/aks/admin-secret.yaml
kubectl -n copilot-sandbox rollout restart deploy/copilot-shim
```

Open `https://${HOST}/admin/` in a browser. The page prompts for the `ADMIN_TOKEN` on load. For production, front `/admin/` with Entra ID SSO (oauth2-proxy sidecar) instead of the shared token.

> **Note:** the scripts in `scripts/aks/` wrap the provisioning steps above end-to-end (`00 → 05 → 10 → 20`). They are the fastest path to a working cluster. The commands documented here and in those scripts stay in sync.

---

## The sandbox environment

Each session runs inside a **Kata VM** — a hardware-virtualized boundary that isolates the agent from the host kernel, from other pods on the same node, and from other sessions on the same cluster. Within that boundary the agent has:

- A full Linux toolchain: `git`, `curl`, `build-essential`, Node.js 24 LTS, Python 3
- A writable `/workspace` directory scoped to this session
- 4 Gi of memory (configurable in `SandboxTemplate`)
- Outbound network access to public package registries (npm, PyPI, GitHub) within the egress allow-list you configure in your NetworkPolicies

The Kata VM layer, the egress allow-list, the per-session ephemeral pod lifecycle, and the late-bound (never env-stored) GitHub token are the actual security controls — not user-land sandboxing within the process.

---

## Local K3s alternative

The base `k8s/` manifests and shim code also run on a single-node K3s cluster, making it possible to try the system without an Azure subscription. The main differences from the AKS path are the Gateway class (Traefik instead of Istio), the absence of a managed TLS certificate, and the absence of Kata VM hardware isolation (pods run as standard runc containers). Set `COPILOT_MC_BASE_URL` to the K3s load-balancer address and follow the same Steps B–G, skipping the AKS-specific `az aks create` and `DefaultDomainCertificate` steps.

---

## Status and caveats

This is an **experimental proof of concept** built by reverse-engineering the Copilot CLI's undocumented `--cloud --experimental` wire protocol. Some things to know before deploying:

- **No affiliation with GitHub.** This project is independent and not endorsed, supported, or affiliated with GitHub, Inc. The Copilot brand and CLI are GitHub's property.
- **Unstable protocol.** The `--cloud` Mission Control protocol is not a public API. It has no stability guarantee and may change in any CLI release, breaking this shim without notice.
- **PoC-grade session state.** The shim holds session state in-memory in a single process. A pod restart loses all active sessions. There is no HA or persistence layer.
- **In-cluster cleartext on the `/bind` hop.** The shim-to-pod `/bind` call travels over in-cluster HTTP (not HTTPS). The NetworkPolicy default-deny restricts which pods can reach port 8080, but the connection is unencrypted within the cluster.
- **NetworkPolicy enforcement via Cilium.** The cluster is provisioned with Azure CNI Powered by Cilium (`--network-dataplane cilium --network-policy cilium`), so NetworkPolicy objects are enforced by the Cilium dataplane. The L7 GitHub-identity auth at the shim provides an additional application-layer control.
- **Managed default domain is preview.** Pod Sandboxing (Kata, `KataVmIsolation`) and the app-routing Istio Gateway API addon are generally available — no preview feature flag is required for either. The AKS managed *default domain* used in the deploy steps is still an Azure preview feature (registered via `DefaultDomainPreview`), so that flag and its behavior may change.

---

## License

This project is licensed under the MIT License — see the [LICENSE](LICENSE) file for details.

