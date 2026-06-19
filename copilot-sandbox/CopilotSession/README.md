# CopilotSession

The pod-side .NET service that runs inside each KAS session pod. It wraps the
**GitHub Copilot SDK** (`GitHub.Copilot.SDK`), accepts steered user messages
from the shim, drives a Copilot session, and translates the SDK's streamed
events into the session event log the shim polls for.

Backend-runtime decision: `docs/adr-backend-runtime.md` (Option A — .NET SDK
service per pod). Credential design: `docs/auth-design.md`.

## Endpoints

The pod starts **env-less and unbound**: a warm pod has no credential until the
shim late-binds one via `POST /bind` (agent-sandbox rejects `spec.env` on warm
pools). The SDK session is created lazily *after* a successful bind. See
`docs/k8s/bind-contract.md`.

| Method | Path        | Purpose                                                        |
|--------|-------------|---------------------------------------------------------------|
| POST   | `/bind`     | Shim late-binds the GitHub token + repo to this warm pod. Bind token rides `Authorization: Bearer` (never the body). **Single-use** — the pod binds exactly once and is never re-bound. Body: `{ session_id, task_id, claim_name, github_token, repository{owner,name}, branch?, problem_statement?, initial_prompt? }`. Returns `200 { "status":"bound", "session_id", "session_active":true }`. |
| POST   | `/message`  | Shim forwards a steered user message. Returns `202` immediately; processing is async. Body: `{ "type": "user_message", "content": "...", "external_id": "..." }`. `type: "abort"` aborts the current turn. **Pre-bind → `409` `{error:"not bound"}`.** |
| GET    | `/events`   | Shim polls for new events. Optional `?since=<ISO-timestamp>` returns only events strictly newer than that. Returns `{ "events": [...], "total": N }`. **Pre-bind → `425` `{error:"not bound"}`.** |
| GET    | `/health`   | `{ "status": "ok", "sessionActive": bool, "bound": bool }`. Always `200` while the HTTP server is up so warm-pool readiness probes pass before bind. |

### `POST /bind` status codes

| Status | Condition |
|--------|-----------|
| `200`  | Bound. GitHub token stored in memory; SDK session starts asynchronously. |
| `400`  | Missing required field / malformed JSON. |
| `401`  | Invalid bind token (SHA-256 mismatch), or `claim_name` mismatch. **Opaque** (`invalid bind token`, no detail) to avoid an auth oracle. |
| `409`  | Pod already bound (second/concurrent bind attempt). |
| `410`  | Bind token already consumed (replay). |
| `422`  | `github_token` failed a basic shape/length check. |
| `503`  | Bind not ready — the token-hash annotation has not yet propagated into the Downward API volume (kubelet refresh lag after claim adoption). The shim retries with backoff. |

## SDK event → session event mapping

The SDK callbacks (`session.On<...>`) are translated by `CopilotSessionService`:

| SDK event                | Emitted session event | Notes                                            |
|--------------------------|-----------------------|--------------------------------------------------|
| `AssistantMessageEvent`  | `assistant.message`   | `data.{messageId, content, turnId}` from `evt.Data`. |
| `SessionIdleEvent`       | `session.idle`        | Turn complete; ready for next input.             |
| `SessionErrorEvent`      | `session.error`       | `data.{message, errorType, statusCode}`. Token is never echoed. |

## Run modes

The service picks a backend at startup and logs it loudly (`Run mode: SDK|STUB`).

### SDK mode (default)

Real Copilot SDK session. `CopilotClient` spawns the **bundled Copilot CLI** in
server mode (JSON-RPC over stdio) — the CLI owns wire auth, not the SDK.

**Credential delivery is late-binding (`docs/k8s/bind-contract.md`).** The pod
starts with **no** GitHub token. The shim delivers it in the `POST /bind` body
after the `SandboxClaim` adopts the warm pod. The token (the value is **never**
logged, written to disk, or placed in env) is held in process memory only and
passed to the SDK as `SessionConfig.GitHubToken`; the repository `{owner,name}` +
`branch?` are passed via `SessionConfig.Cloud.Repository`. There is **no GitHub
token file** under late binding.

The `/bind` call itself is authenticated by a **claim-scoped, single-use bind
token** delivered via the **hash-in-annotation** model (`docs/k8s/bind-delivery.md`):
the shim mints a 256-bit token `T`, presents it as `Authorization: Bearer T`, and
sets only `H = base64(SHA-256(T))` on the `SandboxClaim` annotation. The controller
propagates that annotation onto the adopted pod; the kubelet reflects it into a
**Downward API** file at `/var/run/secrets/bind/token-hash` (override
`BIND_TOKEN_HASH_FILE`). The pod reads the file lazily at `/bind` time,
SHA-256-hashes the presented token, and constant-time-compares it to `H`. The raw
token never appears in any K8s object — only its one-way hash does. Because a warm
pod boots **before** any claim, the file is **empty** until adoption + a kubelet
refresh; during that window `/bind` returns **`503`** so the shim retries. The bind
token is consumed on first success and the cached hash is zeroed from memory.

**Run locally (env-less; bind, then message):**

```powershell
cd copilot-sandbox/CopilotSession
dotnet run
# In another shell — provide the expected bind-token HASH via a file.
# H = base64(SHA-256(<BIND_TOKEN>)). Example minting a token + its hash:
$T = [Convert]::ToBase64String((1..32 | % { Get-Random -Max 256 }))   # the raw token
$H = [Convert]::ToBase64String([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($T)))
Set-Content -NoNewline bind-token-hash.txt $H
$env:BIND_TOKEN_HASH_FILE = "$PWD\bind-token-hash.txt"  # contains base64(SHA-256(T))
# (the bundled CLI uses your logged-in `gh` auth for the github_token value below)
curl -X POST http://localhost:5000/bind -H "Authorization: Bearer $T" `
     -H "Content-Type: application/json" `
     -d '{"session_id":"s1","task_id":"t1","claim_name":"c1","github_token":"<gho_…>","repository":{"owner":"octo-org","name":"octo-repo"}}'
curl -X POST http://localhost:5000/message -H "Content-Type: application/json" `
     -d '{"type":"user_message","content":"Reply with one word: pong","external_id":"t1"}'
curl http://localhost:5000/events
```

> The bundled CLI is downloaded at build time for the build host's arch
> (`GitHub.Copilot.SDK` restores it into `obj/.../copilot-cli/`). For the
> x86-Linux KAS image, build/restore on that arch so the matching CLI bundle
> ships in the container.

### STUB mode (offline / CI / demos)

Set `COPILOT_FORCE_STUB=1` to bypass the SDK entirely. The service emits a
deterministic fake turn (`assistant.message` "I'm a stub response to: …" then
`session.idle`) after a 500 ms simulated delay. No network, no CLI, no token.

```powershell
$env:COPILOT_FORCE_STUB="1"; dotnet run
```

The service also **auto-degrades** SDK → STUB at the first message if the SDK
fails to initialize *and* no explicit token was provided (local/offline safety
net). With an explicit token, an SDK failure is surfaced as `session.error`
instead — it is treated as a real auth/connectivity error, not a reason to fake
a response.

## Build & test

```powershell
dotnet build copilot-sandbox/CopilotSession    # must be 0 errors
```
