# Copilot Cloud Sandbox Shim

A tiny, dependency-free HTTP server that **intercepts the GitHub Copilot CLI's
`--cloud` sandbox-allocation call**, logs everything, returns a plausible
response, and then acts as a **catch-all** so we can observe whatever the CLI
attempts *after* allocation (further HTTP calls and/or a WebSocket upgrade).

This is **Phase A** of the shim scope — a PoC to validate the
`COPILOT_MC_BASE_URL` intercept and discover the post-allocation protocol.

## What it does

When you run `gh copilot -- --experimental --cloud`, the CLI (v1.0.64-0) makes:

```
POST {COPILOT_MC_BASE_URL}/tasks
Authorization: Bearer <token>          (or COPILOT_MC_ACCESS_TOKEN)
Copilot-Integration-Id: <integration_id>
X-Copilot-Agent-Slug: copilot-developer-sandbox
Content-Type: application/json

{ "repositories": [ { "owner": "<owner>", "name": "<repo>" } ] }
   OR
{ "compute": { "scope": "<owner>" } }
```

By setting `COPILOT_MC_BASE_URL=http://localhost:7777/agents`, that POST lands on
this shim at `/agents/tasks`. The shim:

1. **Logs every request** — method, URL, all headers, full body (parsed JSON if
   possible), timestamp — to **stdout** and to `shim-logs/request-*.json`.
2. **Handles `POST /tasks` and `POST /agents/tasks`** — validates the body has a
   `repositories` array or `compute` object, generates a fake UUID session ID,
   and returns a task-creation response shaped like the real one
   (`id`, `name`, `created_at`, `updated_at`, `status`, echoed input).
3. **Catch-all for everything else** — logs the full request (this is how we
   discover the post-allocation flow), returns `200 {"status":"ok"}` for GET/HEAD
   and `501 {"error":"not implemented", ...}` for other methods.
4. **Accepts WebSocket upgrades** — completes the RFC 6455 handshake (101
   Switching Protocols), logs every frame sent/received, replies to PING with
   PONG, and **stays connected** so we can watch the traffic.

It is deliberately crash-resistant: bad input is logged and the server keeps
running.

## Prerequisites

- **Node.js v24+** (uses only built-in `http` and `crypto` — no `npm install`).
- **GitHub CLI (`gh`)** with the Copilot extension that ships the v1.0.64-0
  bundle (the one that has `--cloud`).

Check Node:

```powershell
node --version   # should be v24.x or newer
```

## How to run (two-terminal setup)

### Terminal 1 — start the shim

```powershell
cd C:\Users\asabbour\Git\hosted-copilot-sandbox\shim
node server.js
# or:  .\run-shim.ps1
```

You should see:

```
[shim] Copilot sandbox shim listening on http://localhost:7777
[shim] Set: COPILOT_MC_BASE_URL=http://localhost:7777/agents
[shim] Waiting for connections...
```

### Terminal 2 — run the CLI pointed at the shim

```powershell
cd C:\Users\asabbour\Git\hosted-copilot-sandbox\shim
.\run-with-shim.ps1
```

…or set the env vars yourself and launch:

```powershell
$env:COPILOT_MC_BASE_URL = "http://localhost:7777/agents"
gh copilot -- --experimental --cloud
```

### (Optional) Terminal 3 — pretty-print logs as they arrive

```powershell
cd C:\Users\asabbour\Git\hosted-copilot-sandbox\shim
.\watch-logs.ps1            # only new files
.\watch-logs.ps1 -ShowExisting   # dump existing files first, then watch
```

## What to look for in the logs

1. **The allocation POST** — the first interesting record is `task-create-*.json`
   (or `task-create-invalid-*.json`). Confirm:
   - `X-Copilot-Agent-Slug: copilot-developer-sandbox` header is present.
   - The body is `{ "repositories": [...] }` or `{ "compute": { "scope" } }`.
   - The shim's generated `SESSION ID` (printed prominently on stdout).
2. **Whatever comes next** — the most valuable signal. After the POST, watch for:
   - `catchall-*.json` — a follow-up HTTP GET/POST (e.g., polling task status by
     the session ID, fetching connection details).
   - `ws-upgrade-*.json` + `ws-frame-*.json` — a WebSocket upgrade and the frames
     exchanged once connected. This reveals the live-session attach protocol.

The catch-all and WebSocket logs are the whole point: they tell us what the CLI
expects from a real sandbox backend.

## Environment variables

| Var | Used by | Effect |
|-----|---------|--------|
| `PORT` | shim | Port to listen on (default `7777`). |
| `COPILOT_MC_BASE_URL` | CLI | Mission Control base; set to `http://localhost:7777/agents` so `/tasks` hits the shim. |
| `COPILOT_MC_ACCESS_TOKEN` | CLI | Overrides the bearer token for MC calls. `run-with-shim.ps1` sets a fake JWT for the auth-disabled (local/stub) path. With `GITHUB_TOKEN_AUTH=1`, do NOT set a fake token — omit this var or supply the genuine `gho_…` token from `copilot auth login`. |
| `GITHUB_TOKEN_AUTH` | shim | `1` or `true` → enforce GitHub identity authn + per-task ownership authz on `/agents/*` (except `/healthz`). Unset/`0` (DEFAULT) → all local/stub dev flows unchanged. |
| `GITHUB_API_BASE_URL` | shim | Base for GitHub `/user` introspection (default `https://api.github.com`). Override for GHES deployments or local test mocks. |
| `MAX_TASKS_PER_PRINCIPAL` | shim | Concurrent task cap per GitHub user id when `GITHUB_TOKEN_AUTH=1` (default `5`). Excess creates → `429`. |
| `GITHUB_ALLOWED_USER_IDS` | shim | Comma-separated numeric GitHub user ids (e.g. `103856,42`). When `GITHUB_TOKEN_AUTH=1`: empty/unset → any authenticated principal may proceed; non-empty → only listed ids are allowed, all others → `403 identity_not_allowed`. Whitespace around ids is trimmed; blank entries are ignored. |
| `POD_BASE_URL` | shim | Direct CopilotSession pod URL (single-pod "pod mode"); steer→`/message`, poll `/events`. |
| `K8S_MODE` | shim | `true` to allocate a warm pod via the agent-sandbox `SandboxClaim` + late-bind flow (the only Kubernetes backend). |
| `POD_NAMESPACE` | shim | Namespace for backends (default `copilot-sandbox`). |
| `SANDBOX_API_VERSION` | shim | `extensions.agents.x-k8s.io` version (default `v1alpha1`, served by the installed agent-sandbox controller; override if the served version changes). |
| `SANDBOX_TEMPLATE` | shim | `SandboxTemplate` name the claim references (default `copilot-session`). |
| `WARMPOOL` | shim | `SandboxClaim.spec.warmpool` value (default `default`). |
| `GATEWAY_BASE_URL` | shim | Gateway/router base URL for **post-bind** `/message`+`/events` routing (Part C). Unset → traffic goes direct to the pod. |
| `SANDBOX_PORT` | shim | CopilotSession HTTP port; also the `X-Sandbox-Port` override (default `8080`). |

## GitHub Token Auth (`GITHUB_TOKEN_AUTH=1`)

When the shim is deployed publicly (e.g. on AKS), set `GITHUB_TOKEN_AUTH=1` to enforce:

1. **Authn** — every `/agents/*` request (except `/healthz`) must carry a genuine GitHub OAuth
   bearer token (`gho_…`). The shim calls `GET {GITHUB_API_BASE_URL}/user` to verify the
   identity (5 s timeout). Results are cached by `sha256(token)` for 60 s (positive) / 10 s
   (negative). The raw token is never logged or stored — only the sha256 prefix appears in
   diagnostic output.
2. **Authz-by-identity (allowlist)** — when `GITHUB_ALLOWED_USER_IDS` is set to a non-empty
   comma-separated list of numeric GitHub user ids, any authenticated principal whose id is
   absent from the list is rejected with `403 identity_not_allowed` — before any task action
   is taken. When `GITHUB_ALLOWED_USER_IDS` is empty or unset, any authenticated principal is
   allowed through (authn-only mode, the default). The denied principal's id and login are
   logged for audit; the raw token is never logged.
3. **Authz-by-ownership** — when a task is created, its numeric GitHub user id is stored as the owner.
   Subsequent `/events`, `/steer`, `/rpc`, and WS-upgrade requests for that task are rejected
   with `403 forbidden` if the caller's identity differs from the owner.
4. **Cap** — `MAX_TASKS_PER_PRINCIPAL` (default 5) concurrent tasks per user → `429` when exceeded.

**Failure posture:** network errors and 5xx responses from GitHub are treated as 503 (fail closed — not allowed on error).

### With auth enabled, how to launch the CLI

```powershell
# Option A — simplest: leave COPILOT_MC_ACCESS_TOKEN unset.
# The CLI forwards its own gho_… token from `copilot auth login`.
$env:COPILOT_MC_BASE_URL = "http://<shim-host>/agents"
gh copilot -- --experimental --cloud

# Option B — explicit token:
$env:COPILOT_MC_BASE_URL     = "http://<shim-host>/agents"
$env:COPILOT_MC_ACCESS_TOKEN = (gh auth token)
gh copilot -- --experimental --cloud

# Using run-with-shim.ps1 -AuthEnabled (omits the fake JWT):
.\run-with-shim.ps1 -AuthEnabled
```

**DO NOT** set `COPILOT_MC_ACCESS_TOKEN` to a fake or placeholder JWT when `GITHUB_TOKEN_AUTH=1` — the shim will correctly reject it with `401`.

### Auth-disabled default (local dev / stub / k3d)

When `GITHUB_TOKEN_AUTH` is unset or `0` (the default), the shim behaves exactly as before:
- Any bearer (including a fake JWT) is accepted.
- `run-with-shim.ps1` without `-AuthEnabled` injects the fake JWT as before.
- `run-test.cmd` and the automated test harnesses pass unchanged.



## agent-sandbox backend (`K8S_MODE=true`)

Allocates a **pre-warmed** CopilotSession pod through agent-sandbox and late-binds
the GitHub token over `/bind` using the **hash-in-annotation** model
(`docs/k8s/bind-delivery.md`). This is the **only** Kubernetes backend. Per session
the shim:

1. Mints a 256-bit single-use token `T` (`crypto.randomBytes(32)` → base64url),
   held **in memory only** — never logged, never written to disk.
2. Computes `H = base64(SHA-256(T))`.
3. Creates a `SandboxClaim` (`sandboxclaim-<safeId>`) referencing the warm pool
   (`warmpool: default`), **no `spec.env`**, with
   `additionalPodMetadata.annotations` carrying
   `bind.copilot-sandbox.githubcopilot.com/token-hash: H` and `.../claim`.
4. Waits for the claim's `Ready` condition, reads the pod address from
   `status.sandboxStatus.podIPs[0]` (fallback `serviceFQDN`).
5. `POST /bind` **direct shim→pod** on `:8080` with `Authorization: Bearer T`
   (never via the router — bind-contract T5). `200` = bound; `503` = retry with
   bounded backoff (hash annotation not projected yet); `401/409/410` = security
   incident → tear the claim down, never reuse the pod. `T` is scrubbed after use.
6. **Teardown:** delete the `SandboxClaim` (controllers GC the Sandbox/Pod/Service;
   no bind Secret exists to GC).

### Routing session traffic through the Gateway → router (Part C)

`/bind` is always direct. **After** bind, `/message` and `/events` route through
the **Gateway → sandbox-router** when `GATEWAY_BASE_URL` is set. The router is
header-addressed: the shim stamps `X-Sandbox-ID: <sandbox-name>`,
**`X-Sandbox-Port: 8080`** (the router defaults to `8888` — always overridden),
`X-Sandbox-Namespace`, and optional `X-Sandbox-Pod-IP`. `pollPodEvents` and
`forwardSteerToPod` use the same HTTP shape — only the base URL + headers change.

```powershell
# Point session traffic at the Traefik Gateway (k3d host ports 8081→LB:80):
$env:K8S_MODE = "true"
$env:SANDBOX_API_VERSION = "v1alpha1"     # served by the installed agent-sandbox controller
$env:GATEWAY_BASE_URL = "http://localhost:8081"
# …or, in-cluster, straight at the router Service:
#   GATEWAY_BASE_URL=http://sandbox-router-svc.sandbox-router.svc.cluster.local:8080
node server.js
```

When `GATEWAY_BASE_URL` is unset the shim falls back to addressing the pod
directly (bootstrap). Full e2e (a real warm pod served via the router) is the next
batch — the routing path is wired and `node --check`-clean, but not yet e2e-verified
end-to-end on a live warm pod.

> **Auth note:** `--cloud` has earlier gates (`requires authentication`,
> `requires remote sessions to be available`). `COPILOT_MC_ACCESS_TOKEN` only
> overrides the token on the MC HTTP call itself; if an earlier gate rejects you,
> run `copilot auth login` once, then retry. You usually only need to capture the
> POST — Ctrl-C after it lands.

## Files

| File | Purpose |
|------|---------|
| `server.js` | The shim (HTTP + WebSocket, dependency-free). |
| `run-shim.ps1` | Starts the shim (foreground or `-Background`). |
| `run-with-shim.ps1` | Sets env vars and launches `gh copilot -- --experimental --cloud`. |
| `watch-logs.ps1` | Tails `shim-logs/` and pretty-prints new JSON records. |
| `shim-logs/` | Per-request/-frame JSON logs (git-ignored). |
