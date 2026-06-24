#!/usr/bin/env node
"use strict";

/*
 * Copilot Cloud Sandbox Shim  v0.6
 * --------------------------------------------------------------------------
 * Intercepts the GitHub Copilot CLI `--cloud` allocation call:
 *
 *   POST {COPILOT_MC_BASE_URL}/tasks
 *   X-Copilot-Agent-Slug: copilot-developer-sandbox
 *   { "repositories": [{ "owner", "name" }] }  OR  { "compute": { "scope" } }
 *
 * It logs everything verbosely (stdout + shim-logs/*.json), returns a
 * plausible task-creation response, and acts as a catch-all so we can observe
 * whatever the CLI attempts AFTER allocation (HTTP or WebSocket upgrade).
 *
 * PoC: zero external dependencies — Node.js built-in `http`/`crypto` only.
 *
 * v0.6 changes (Basher):
 *   - POST /tasks response: field renamed status→state, sessions[] added
 *   - GET  /tasks/{id}                  new getTask endpoint
 *   - POST /tasks/{id}/rpc              async: stores result, returns {id} only
 *   - GET  /tasks/{id}/rpc/{reqId}      new fetchRpcResponse endpoint
 *   - handleSteer: warns on unknown type (user_message|abort|mode_switch)
 * v0.7 changes (Basher):
 *   - handleEvents: injects session.resume event once on reconnect (_firstPollDone/_resumeInjected flags)
 * v0.8 changes (Basher):
 *   - K8S_MODE: per-session pod/service/secret creation and cleanup via in-cluster K8s API
 *   - startPodPoller: per-session podUrl overrides global POD_BASE_URL
 *   - cleanupSession: clears poller, deletes K8s resources, removes from map
 *   - 2-hour TTL sweep (every 10 min) auto-cleans stale sessions
 *   - GET /healthz endpoint for liveness/readiness probes
 * v1.0 changes (Basher):
 *   - Single Kubernetes backend: agent-sandbox SandboxClaim + late-bind only.
 *     Removed the raw per-session Pod/Service/Secret path and the K8S_BACKEND
 *     switch. K8S_MODE=true now always uses agent-sandbox.
 *   - SANDBOX_API_VERSION default → v1alpha1 (served by the installed controller)
 * v1.1 changes (Basher):
 *   - GITHUB_TOKEN_AUTH=1: verified GitHub identity authn + per-task ownership authz on /agents/*
 *   - GITHUB_API_BASE_URL: introspection base (overridable for GHES or local test mock)
 *   - MAX_TASKS_PER_PRINCIPAL: concurrent task cap per GitHub user id (env, default 5) → 429
 *   - Token cache: sha256(token)-keyed; 60 s positive TTL, 10 s negative TTL; raw token never stored
 *   - When GITHUB_TOKEN_AUTH unset/0 (DEFAULT), all local/stub dev flows are unchanged
 * v1.2 changes (Basher):
 *   - GITHUB_ALLOWED_USER_IDS: static identity allowlist (comma-separated numeric ids).
 *     Empty/unset → allow any authenticated principal (authn-only, preserving v1.1 behavior).
 *     Non-empty → 403 identity_not_allowed for any principal whose id is absent from the set.
 *     Enforced in enforceAuth immediately after verifyBearer resolves the principal.
 */

const http = require("http");
const https = require("https");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const PORT = parseInt(process.env.PORT, 10) || 7777;
const LOG_DIR = path.join(__dirname, "shim-logs");

// --------------------------------------------------------------------------
// Transparent proxy mode (shim v0.5)
// When PROXY_TARGET is set (e.g. https://api.githubcopilot.com), every
// request is forwarded to that host, the real response is logged to disk,
// and the unmodified response is returned to the CLI.
// Use this to capture the live protocol without stubbing anything.
//
//   PROXY_TARGET=https://api.githubcopilot.com \
//   COPILOT_MC_BASE_URL=http://localhost:7777/agents \
//   node shim/server.js
// --------------------------------------------------------------------------
const PROXY_TARGET = process.env.PROXY_TARGET || null;

// Forward req to PROXY_TARGET, stream response back to CLI, log both sides.
function proxyRequest(req, res, rawBody) {
  const target = new URL(PROXY_TARGET);
  // Forward the incoming path unchanged. With COPILOT_MC_BASE_URL pointing at
  // http://localhost:7777/agents, the CLI sends the FULL path including /agents
  // (e.g. POST /agents/tasks), so req.url is already /agents/tasks. The real
  // upstream is ${COPILOT_API_URL}/agents/tasks (verified in the CLI bundle:
  // mission-control base = `${Ya(authInfo)}/agents`, client appends `/tasks`).
  // Prepending /agents here caused the 404 from /agents/agents/tasks.
  // If PROXY_TARGET itself includes a base path, honor it as a prefix.
  const basePrefix = target.pathname.replace(/\/+$/, ""); // "" for bare origin
  const upstreamPath = basePrefix + (req.url || "/");

  const options = {
    hostname: target.hostname,
    port: target.port || 443,
    path: upstreamPath,
    method: req.method,
    headers: {
      ...req.headers,
      host: target.hostname,           // replace localhost with real host
      "content-length": Buffer.byteLength(rawBody || ""),
    },
  };

  console.log(`[shim:proxy] → ${req.method} https://${target.hostname}${upstreamPath}`);

  const upstreamReq = https.request(options, (upstreamRes) => {
    const chunks = [];
    upstreamRes.on("data", (c) => chunks.push(c));
    upstreamRes.on("end", () => {
      const responseBody = Buffer.concat(chunks);
      let parsedResponse;
      try { parsedResponse = JSON.parse(responseBody.toString("utf8")); } catch (_) { parsedResponse = null; }

      console.log(`[shim:proxy] ← ${upstreamRes.statusCode} ${req.method} ${upstreamPath}`);

      // Log the full round-trip.
      const stamp = nowIso().replace(/[:.]/g, "-");
      const logFile = path.join(LOG_DIR, `proxy-${stamp}.json`);
      try {
        fs.writeFileSync(logFile, JSON.stringify({
          kind: "proxy",
          timestamp: nowIso(),
          request: redactSecrets({
            method: req.method,
            url: req.url,
            upstreamUrl: `https://${target.hostname}${upstreamPath}`,
            headers: req.headers,
            body: tryParseJson(rawBody) ?? rawBody,
          }),
          response: redactSecrets({
            status: upstreamRes.statusCode,
            headers: upstreamRes.headers,
            body: parsedResponse ?? responseBody.toString("utf8"),
          }),
        }, null, 2), "utf8");
        console.log(`[shim:proxy] logged → ${logFile}`);
      } catch (err) {
        console.error(`[shim:proxy] failed to write log: ${err.message}`);
      }

      // Return the real response to the CLI unchanged.
      res.writeHead(upstreamRes.statusCode, upstreamRes.headers);
      res.end(responseBody);
    });
  });

  upstreamReq.on("error", (err) => {
    console.error(`[shim:proxy] upstream error: ${err.message}`);
    if (!res.headersSent) {
      res.writeHead(502, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "proxy upstream error", detail: err.message }));
    }
  });

  if (rawBody) upstreamReq.write(rawBody);
  upstreamReq.end();
}

// --------------------------------------------------------------------------
// Pod backend configuration (shim v0.4)
// When POD_BASE_URL is set (e.g. http://localhost:8080), the shim runs in
// "pod mode": steered user messages are forwarded to the .NET pod service and
// a background poller pulls the pod's session events into the per-session
// buffer the CLI consumes. When unset, the shim stays in "stub mode" (static
// session.start + session.idle only) — useful for protocol testing.
// --------------------------------------------------------------------------
const POD_BASE_URL = process.env.POD_BASE_URL || null;
const POD_POLL_INTERVAL_MS = parseInt(process.env.POD_POLL_INTERVAL_MS, 10) || 250;
// Error backoff for the pod-event poller. On a failed poll (non-2xx or
// fetch/connect failure) the per-session interval doubles from the base up to
// this cap, then resets to the base on the next successful poll. This stops a
// failing poller from flooding the sandbox-router in a tight retry loop.
const POD_POLL_MAX_BACKOFF_MS = parseInt(process.env.POD_POLL_MAX_BACKOFF_MS, 10) || 15000;
// After this many CONSECUTIVE failed polls the poller is treated as a zombie
// (sandbox gone / unreachable for a sustained window), stopped, and its session
// removed. With the backoff schedule above this is ~75s of sustained failure —
// long enough to ride out a brief router restart, short enough to stop the flood.
const POD_POLL_MAX_FAILURES = parseInt(process.env.POD_POLL_MAX_FAILURES, 10) || 10;

// --------------------------------------------------------------------------
// Kubernetes API client (K8S_MODE only)
// Uses in-cluster service account credentials. Zero external deps.
// --------------------------------------------------------------------------
const K8S_MODE = process.env.K8S_MODE === "true";
const POD_NAMESPACE = process.env.POD_NAMESPACE || "copilot-sandbox";

// Cluster identity for the "session bound" status line (Issue A). Non-secret,
// injected via the shim Deployment env; sensible defaults for local runs.
const CLUSTER_NAME   = process.env.CLUSTER_NAME   || "copilot-sandbox-aks";
const CLUSTER_REGION = process.env.CLUSTER_REGION || "westus2";
const CLUSTER_ISOLATION = process.env.CLUSTER_ISOLATION || "kata";

// --------------------------------------------------------------------------
// Kubernetes backend (shim v1.0)
// When K8S_MODE=true the shim allocates a warm pod via an agent-sandbox
// SandboxClaim and late-binds it over /bind using the hash-in-annotation token
// model (docs/k8s/bind-delivery.md). This is the ONE and ONLY Kubernetes
// backend — there is no per-session raw Pod/Service/Secret path anymore.
// --------------------------------------------------------------------------

// agent-sandbox CRD + warm-pool wiring (matches k8s/sandbox-*.yaml).
// The agent-sandbox v0.4.6 controller installed on the cluster serves v1alpha1
// (verified live against the running cluster). Keep it overridable via
// SANDBOX_API_VERSION in case the served version changes.
const SANDBOX_API_GROUP = "extensions.agents.x-k8s.io";
const SANDBOX_API_VERSION = process.env.SANDBOX_API_VERSION || "v1alpha1";
const SANDBOX_TEMPLATE_NAME = process.env.SANDBOX_TEMPLATE || "copilot-session";
// SandboxClaim.spec.warmpool value: `default` adopts the default warm pool
// (docs/k8s/bind-delivery.md §5.3). Override with the pool name if needed.
const WARMPOOL = process.env.WARMPOOL || "default";
// Annotation keys carrying the bind-token hash + claim name onto the adopted pod
// (docs/k8s/bind-delivery.md §3.1). NOT in a restricted domain.
const ANNOT_TOKEN_HASH = "bind.copilot-sandbox.githubcopilot.com/token-hash";
const ANNOT_CLAIM = "bind.copilot-sandbox.githubcopilot.com/claim";
// CopilotSession HTTP port (the pod listens here; the router default is 8888 so
// we always override X-Sandbox-Port to this).
const SANDBOX_PORT = parseInt(process.env.SANDBOX_PORT, 10) || 8080;

// --------------------------------------------------------------------------
// Router / Gateway addressing (Part C) — agent-sandbox backend only.
// After /bind (which is ALWAYS direct shim→pod, bind-contract T5), session
// traffic (/message, /events) is routed through the Gateway → sandbox-router,
// which is header-addressed: X-Sandbox-ID + X-Sandbox-Port (override the router's
// 8888 default to 8080) + X-Sandbox-Namespace, optional X-Sandbox-Pod-IP.
//   GATEWAY_BASE_URL examples:
//     host (k3d):     http://localhost:8081           (8081→LB:80→Traefik Gateway)
//     in-cluster:     http://sandbox-router-svc.sandbox-router.svc.cluster.local:8080
// When unset, session traffic falls back to the direct pod address (bootstrap).
// --------------------------------------------------------------------------
const GATEWAY_BASE_URL = process.env.GATEWAY_BASE_URL || null;
// Bounded retry budget for /bind 503s (hash annotation not yet projected —
// kubelet Downward API refresh lag, bind-delivery.md §2).
const BIND_MAX_ATTEMPTS = parseInt(process.env.BIND_MAX_ATTEMPTS, 10) || 90;
const BIND_RETRY_BASE_MS = parseInt(process.env.BIND_RETRY_BASE_MS, 10) || 1000;
const BIND_RETRY_MAX_MS = parseInt(process.env.BIND_RETRY_MAX_MS, 10) || 5000;
const CLAIM_READY_TIMEOUT_MS = parseInt(process.env.CLAIM_READY_TIMEOUT_MS, 10) || 60000;

// --------------------------------------------------------------------------
// GitHub Token Auth (shim v1.1 / v1.2)
// GITHUB_TOKEN_AUTH=1 — enforce authn+ownership on /agents/* (except /healthz).
// When unset/0 (DEFAULT), the local/stub dev flow is completely unchanged.
// GITHUB_API_BASE_URL     — introspection base; default https://api.github.com
//                           Override for GHES deployments or local test mocks.
// MAX_TASKS_PER_PRINCIPAL — concurrent task cap per GitHub user id (default 5).
// GITHUB_ALLOWED_USER_IDS — comma-separated numeric GitHub user ids (v1.2).
//   Empty/unset → allow any authenticated principal (authn-only mode).
//   Non-empty   → only ids in this set pass enforceAuth; others → 403.
//   Only active when GITHUB_TOKEN_AUTH=1 (no principal → no check).
// --------------------------------------------------------------------------
const GITHUB_TOKEN_AUTH = process.env.GITHUB_TOKEN_AUTH === "1" || process.env.GITHUB_TOKEN_AUTH === "true";
const GITHUB_API_BASE_URL = (process.env.GITHUB_API_BASE_URL || "https://api.github.com").replace(/\/+$/, "");
const MAX_TASKS_PER_PRINCIPAL = parseInt(process.env.MAX_TASKS_PER_PRINCIPAL, 10) || 5;
// Parse once at startup; compared as strings against String(principal.id).
// NOTE (admin v1.3): this Set is intentionally mutable at runtime. The shim seeds
// it from GITHUB_ALLOWED_USER_IDS at startup, but POST /admin/allowlist can
// clear()/add() its members live. Runtime edits are IN-MEMORY ONLY — they are NOT
// written back to the copilot-shim-allowlist ConfigMap and are lost on pod restart.
const GITHUB_ALLOWED_USER_IDS = (() => {
  const raw = process.env.GITHUB_ALLOWED_USER_IDS || "";
  const ids = raw.split(",").map(s => s.trim()).filter(Boolean);
  return new Set(ids);
})();

// --------------------------------------------------------------------------
// Admin API + UI (shim v1.3)
// ADMIN_TOKEN gates every /admin/* API route (the UI HTML page itself is
// served unauthenticated so it can prompt for the token). This is a SEPARATE
// credential from the GitHub identity auth on /agents/* — admin routes never
// touch the GitHub introspection gate. When ADMIN_TOKEN is empty/unset the
// admin API is effectively disabled (every request → 401 admin_unauthorized).
// --------------------------------------------------------------------------
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || "";

// When true, the shim injects diagnostic `session.info` events (🔄 SDK replied,
// 🔗 Bound, 📨 Message received) into the CLI-visible event stream. These are
// debugging aids that clutter the TUI with status lines, so they default OFF.
// Set SHIM_DEBUG_EVENTS=1 (or true/yes/on) to surface them in the CLI.
const SHIM_DEBUG_EVENTS = /^(1|true|yes|on)$/i.test(process.env.SHIM_DEBUG_EVENTS || "");

// Entra ID (Azure AD) JWT validation for the admin API.
// Set these to the same values used in the React build args.
const ENTRA_CLIENT_ID = process.env.ENTRA_CLIENT_ID || "2cfbe99c-9192-4948-9389-03a9b3efe717";
const ENTRA_TENANT_ID = process.env.ENTRA_TENANT_ID || "72f988bf-86f1-41af-91ab-2d7cd011db47";

// JWKS cache — refreshed every hour.
let _jwksKeys = null;
let _jwksCacheTs = 0;
async function fetchJwks() {
  const now = Date.now();
  if (_jwksKeys && now - _jwksCacheTs < 3600_000) return _jwksKeys;
  try {
    const r = await fetch(`https://login.microsoftonline.com/${ENTRA_TENANT_ID}/discovery/v2.0/keys`);
    const d = await r.json();
    _jwksKeys = d.keys || [];
    _jwksCacheTs = now;
  } catch (e) {
    console.warn(`[shim] JWKS fetch failed: ${e.message}`);
  }
  return _jwksKeys || [];
}

function b64urlDecode(s) {
  return Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

async function validateEntraJwt(token) {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  let header, payload;
  try {
    header = JSON.parse(b64urlDecode(parts[0]));
    payload = JSON.parse(b64urlDecode(parts[1]));
  } catch { return null; }
  // Fast claim checks before expensive crypto.
  const now = Math.floor(Date.now() / 1000);
  if (payload.exp && payload.exp < now) return null;
  if (payload.aud !== ENTRA_CLIENT_ID) return null;
  if (payload.tid !== ENTRA_TENANT_ID) return null;
  // Signature verification (RS256).
  try {
    const crypto = require("crypto");
    const keys = await fetchJwks();
    const jwk = keys.find(k => k.kid === header.kid && k.kty === "RSA");
    if (!jwk) return null;
    const pubKey = crypto.createPublicKey({ key: jwk, format: "jwk" });
    const verifier = crypto.createVerify("SHA256");
    verifier.update(`${parts[0]}.${parts[1]}`);
    if (!verifier.verify(pubKey, b64urlDecode(parts[2]))) return null;
  } catch (e) {
    console.warn(`[shim] JWT verify error: ${e.message}`);
    return null;
  }
  return payload;
}

// --------------------------------------------------------------------------
// In-memory session state
// Map<taskId, { taskId, sessionId, createdAt, events: [...], steers: [...] }>
// --------------------------------------------------------------------------
const sessions = new Map();

// --------------------------------------------------------------------------
// Admin audit ring buffer (shim v1.3)
// Records the outcome of every auth-gate decision (HTTP + WS) so the admin UI
// can show a rolling auth log. Capped at ADMIN_AUDIT_MAX entries (oldest
// dropped). In-memory only — never persisted, never contains raw tokens.
//   entry: { ts, event: "auth_ok"|"auth_denied"|"auth_blocked", userId, login, taskId }
// --------------------------------------------------------------------------
const ADMIN_AUDIT_MAX = 200;
const authAudit = [];
function recordAudit(event, principal, taskId) {
  authAudit.push({
    ts: nowIso(),
    event,
    userId: principal && principal.id != null ? principal.id : null,
    login: principal && principal.login ? principal.login : null,
    taskId: taskId || null,
  });
  if (authAudit.length > ADMIN_AUDIT_MAX) authAudit.shift();
}

// Extract a task id from any /tasks/{id}[/...] URL path, or null.
function taskIdFromUrl(url) {
  const p = (url || "").split("?")[0];
  const m = p.match(/\/tasks\/([^/]+)/);
  return m ? m[1] : null;
}

// --------------------------------------------------------------------------
// In-memory RPC result store  (shim v0.6)
// Map< `${taskId}:${reqId}`, { state, result } >
// Populated on POST /rpc; consumed by GET /rpc/{reqId}.
// --------------------------------------------------------------------------
const rpcResults = new Map();
// Per-task selected model (set via session.model.setCurrent RPC)
const taskSelectedModel = new Map();
// Per-task real model info derived from the Copilot models API during
// session.model.list. Shape: { defaultModel: string|null, models: [{id,name}] }.
// Used so session.model.getCurrent / session.get report a REAL model instead of
// a hard-coded placeholder.
const taskModelInfo = new Map();

// Last-resort model id used only until the real models API has answered. The
// real default (taskModelInfo) and the user's explicit selection both take
// precedence — see resolveCurrentModel(). Override via DEFAULT_MODEL.
const DEFAULT_MODEL = process.env.DEFAULT_MODEL || "gpt-4o";

// --------------------------------------------------------------------------
// LLM source configuration (shim v1.5 — BYOK / provider override)
// Seeded from env vars; mutable at runtime via POST /admin/llm-config.
// Shape mirrors the Copilot SDK ProviderConfig from docs/byok.md.
// --------------------------------------------------------------------------
const llmConfig = {
  // 'github-copilot' | 'foundry' | 'aks-ai-manager'
  source: process.env.LLM_SOURCE || "github-copilot",
  foundry: {
    type:           process.env.FOUNDRY_TYPE            || "openai",   // 'openai'|'azure'|'anthropic'
    baseUrl:        process.env.FOUNDRY_BASE_URL        || "",
    model:          process.env.FOUNDRY_MODEL           || "",         // deployment name
    apiKey:         process.env.FOUNDRY_API_KEY         || "",
    bearerToken:    process.env.FOUNDRY_BEARER_TOKEN    || "",
    wireApi:        process.env.FOUNDRY_WIRE_API        || "responses",// 'completions'|'responses'
    azureApiVersion:process.env.FOUNDRY_AZURE_API_VERSION || "2024-10-21",
  },
  aksAiManager: {
    subscriptionId: process.env.AKS_AI_MGR_SUBSCRIPTION || "",
    resourceGroup:  process.env.AKS_AI_MGR_RG           || "",
    aiManagerName:  process.env.AKS_AI_MGR_NAME         || "",
    namespaceName:  process.env.AKS_AI_MGR_NAMESPACE    || "",
    endpoint:       process.env.AKS_AI_MGR_ENDPOINT     || "",
    apiKey:         process.env.AKS_AI_MGR_API_KEY      || "",
    model:          process.env.AKS_AI_MGR_MODEL        || "",
  },
};

// Integration id the CLI presents to api.githubcopilot.com. Required header on
// both the token-exchange and the /models call (see docs/auth-design.md §1.4).
const COPILOT_INTEGRATION_ID = process.env.COPILOT_INTEGRATION_ID || "copilot-developer-cli";
const COPILOT_EDITOR_VERSION = process.env.COPILOT_EDITOR_VERSION || "copilot-sandbox-shim/1.0";

// Exchange a raw GitHub OAuth token (gho_…) for a short-lived Copilot API token
// (tid=…;exp=…). api.githubcopilot.com only accepts the minted Copilot token —
// a raw gho_ token is rejected (401), which is why session.model.list returned
// the hardcoded fallback whenever GITHUB_TOKEN_AUTH forced a gho_ token on the
// wire. Returns the minted token string, or null if exchange fails (e.g. the
// caller already handed us a Copilot token — the auth-disabled/k3s path).
function mintCopilotToken(githubToken) {
  const base = GITHUB_API_BASE_URL.replace(/^https?:\/\//, "");
  const slash = base.indexOf("/");
  const hostname = slash === -1 ? base : base.slice(0, slash);
  const prefix = slash === -1 ? "" : base.slice(slash);
  return new Promise((resolve) => {
    const options = {
      hostname,
      path: `${prefix}/copilot_internal/v2/token`,
      method: "GET",
      headers: {
        "Authorization": `token ${githubToken}`,
        "Editor-Version": COPILOT_EDITOR_VERSION,
        "Copilot-Integration-Id": COPILOT_INTEGRATION_ID,
        "User-Agent": "copilot-sandbox-shim",
        "Accept": "application/json",
      },
    };
    const hreq = https.request(options, (hres) => {
      let raw = "";
      hres.on("data", (c) => { raw += c; });
      hres.on("end", () => {
        if (hres.statusCode !== 200) { resolve(null); return; }
        try {
          const parsed = JSON.parse(raw);
          resolve(parsed && parsed.token ? parsed.token : null);
        } catch (_) { resolve(null); }
      });
    });
    hreq.on("error", () => resolve(null));
    hreq.end();
  });
}

// Pick the model the API marks as the chat default. Falls back through the
// common flags emitted by api.githubcopilot.com/models, then the first id.
function pickDefaultModel(rawModels) {
  if (!Array.isArray(rawModels) || rawModels.length === 0) return null;
  const byDefault = rawModels.find((m) => m && (m.is_chat_default === true || m.isChatDefault === true));
  if (byDefault && byDefault.id) return byDefault.id;
  const picker = rawModels.find((m) => m && m.model_picker_enabled === true && m.preview !== true);
  if (picker && picker.id) return picker.id;
  const first = rawModels.find((m) => m && m.id);
  return first ? first.id : null;
}

// Resolve the model to report as "current" for a task: an explicit user
// selection wins, then the real API default, then the conservative fallback.
function resolveCurrentModel(taskId) {
  const sel = taskSelectedModel.get(taskId);
  if (sel && sel.modelId) return sel.modelId;
  const info = taskModelInfo.get(taskId);
  // The model the SDK actually reports via assistant.usage is ground truth.
  if (info && info.realModel) return info.realModel;
  if (info && info.defaultModel) return info.defaultModel;
  return DEFAULT_MODEL;
}

// Record the REAL model the SDK is using (learned from polled assistant.usage
// events) and tell the CLI about it once via a session.model_change event so the
// UI indicator reflects reality instead of the gpt-4o/Auto placeholder.
function recordRealModel(taskId, model) {
  if (!model) return;
  const info = taskModelInfo.get(taskId) || { defaultModel: null, models: [] };
  if (info.realModel === model) return; // unchanged — nothing to announce
  const prev = info.realModel || info.defaultModel || null;
  info.realModel = model;
  taskModelInfo.set(taskId, info);
  const session = sessions.get(taskId);
  // Don't override an explicit user selection in the UI indicator.
  if (session && !(taskSelectedModel.get(taskId)?.modelId)) {
    pushEvent(session, {
      id: `evt-model-${uuidv4().replace(/-/g, "").slice(0, 12)}`,
      type: "session.model_change",
      timestamp: new Date().toISOString(),
      data: { newModel: model, ...(prev ? { previousModel: prev } : {}) },
    });
  }
  console.log(`[shim] real SDK model detected from assistant.usage: ${prev ?? "none"} → ${model}`);
}

// Ensure the log directory exists.
try {
  fs.mkdirSync(LOG_DIR, { recursive: true });
} catch (err) {
  console.error(`[shim] WARNING: could not create log dir ${LOG_DIR}: ${err.message}`);
}

// --------------------------------------------------------------------------
// Helpers
// --------------------------------------------------------------------------

function nowIso() {
  return new Date().toISOString();
}

// Single clock domain for the CLI-visible event buffer.
//
// The CLI's collectNewEvents advances ONE monotonic `lastSeenTimestamp`
// watermark (string localeCompare) across EVERY event it polls, and silently
// drops any event whose timestamp is <= that watermark. The shim merges two
// independent wall clocks into one buffer: pod-clock events (assistant.message,
// session.idle, …) and shim-clock synthesized events (session.start/idle,
// user.message, the 🔄/📨 debug session.info notices). With two unsynchronized
// clocks, a shim-clock event stamped `new Date()` can land AHEAD of a genuine
// pod event that arrives later, poisoning the watermark so the real
// assistant.message is filtered out and never rendered (while the admin portal,
// which has no watermark, still shows it).
//
// Fix: every event entering the CLI-visible buffer is re-stamped here with a
// strictly-increasing shim-clock timestamp, so timestamp order == insertion
// order in a SINGLE clock domain — exactly what the CLI's watermark assumes.
// The pod's original timestamp is preserved on data._podTimestamp for debugging
// and is still used (separately) to drive the pod-side `?since=` cursor.
function pushEvent(session, evt) {
  if (!session || !evt) return evt;
  if (!Array.isArray(session.events)) session.events = [];
  let nowMs = Date.now();
  const lastMs = session._lastBufferTs ? new Date(session._lastBufferTs).getTime() : 0;
  if (nowMs <= lastMs) nowMs = lastMs + 1;
  const stamp = new Date(nowMs).toISOString();
  if (typeof evt.timestamp === "string" && evt.timestamp !== stamp) {
    if (evt.data && typeof evt.data === "object" && evt.data._podTimestamp === undefined) {
      evt.data._podTimestamp = evt.timestamp;
    }
  }
  evt.timestamp = stamp;
  session._lastBufferTs = stamp;
  session.events.push(evt);
  return evt;
}

// Filesystem-safe timestamp for log filenames.
function fileStamp() {
  return nowIso().replace(/[:.]/g, "-");
}

function uuidv4() {
  // Node 24 has crypto.randomUUID — use it; fall back just in case.
  if (typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const b = crypto.randomBytes(16);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// SHA-256 hex digest — used as a cache key for tokens so the raw token is never stored.
function sha256Hex(str) {
  return crypto.createHash("sha256").update(str, "utf8").digest("hex");
}

// Persist a structured record to disk + echo a short line to stdout.
// Defense-in-depth: the payload is ALWAYS passed through redactSecrets before it
// touches disk, so no persist sink (current or future) can ever emit a raw
// Authorization header or github_token. redactSecrets is idempotent, so records
// that were already redacted at construction are unaffected.
function persist(kind, record) {
  const stamp = fileStamp();
  const file = path.join(LOG_DIR, `${kind}-${stamp}.json`);
  const payload = redactSecrets({ kind, loggedAt: nowIso(), ...record });
  try {
    fs.writeFileSync(file, JSON.stringify(payload, null, 2), "utf8");
  } catch (err) {
    console.error(`[shim] WARNING: failed to write log ${file}: ${err.message}`);
  }
  return file;
}

function tryParseJson(raw) {
  if (!raw || !raw.length) return undefined;
  try {
    return JSON.parse(raw);
  } catch (_e) {
    return undefined;
  }
}

// --------------------------------------------------------------------------
// Secret redaction (bind-contract.md §5.1/5.5, bind-delivery.md §5.5)
// --------------------------------------------------------------------------
// The inbound POST /tasks allocation call carries the REAL GitHub credential in
// its `Authorization: Bearer <github_token>` header (and credential fields may
// appear in request bodies). Redaction of the `Authorization` header and
// `github_token` in ALL shim logging/persistence is a NON-DISABLEABLE contract
// requirement. `redactSecrets` returns a DEEP COPY with secrets masked; it MUST
// only ever be applied to the copy that gets logged or persisted — NEVER to the
// real outbound request/headers.

// Body/header keys whose VALUE must always be masked (matched case-insensitively).
const SECRET_KEYS = new Set([
  "authorization",
  "github_token",
  "token",
  "access_token",
  "bind_token",
  "proxy-authorization",
  // Attachment payloads are allowed, but their raw bytes must never be logged.
  "data_url",
  "dataurl",
  "base64",
  "content_base64",
  "contentbase64",
  "image_data",
  "imagedata",
  "file_data",
  "filedata",
]);

const REDACTED = "***redacted***";
const ALLOWED_IMAGE_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/gif",
  "image/webp",
  "image/bmp",
  "image/avif",
]);

// Mask an Authorization-style header value, preserving the auth scheme prefix
// (e.g. "Bearer ***redacted***") so logs stay diagnostically useful.
function maskAuthValue(value) {
  if (typeof value !== "string") return REDACTED;
  const m = /^(\s*bearer\s+)/i.exec(value);
  if (m) return value.slice(0, m[0].length) + REDACTED;
  return REDACTED;
}

// Mask secrets that appear inside a raw string (e.g. bodyRaw, a serialized
// JSON blob, or any free-form text): bearer tokens and JSON/querystring-style
// credential fields.
function redactString(str) {
  if (typeof str !== "string" || str.length === 0) return str;
  let out = str.replace(/(bearer\s+)([^\s"']+)/gi, `$1${REDACTED}`);
  out = out.replace(
    /("?(?:github_token|access_token|bind_token|token)"?\s*[:=]\s*"?)([^"'\s,}&]+)/gi,
    `$1${REDACTED}`
  );
  out = out.replace(
    /("?(?:data_url|dataUrl|base64|content_base64|contentBase64|image_data|imageData|file_data|fileData)"?\s*[:=]\s*"?)([^"'\s,}&]+)/gi,
    `$1${REDACTED}`
  );
  out = out.replace(
    /data:[^"'\s,}]+;base64,[A-Za-z0-9+/=]+/gi,
    `data:image/*;base64,${REDACTED}`
  );
  return out;
}

// Return a DEEP COPY of an arbitrary value with all secrets masked. Never
// mutates the input.
function deepRedact(value) {
  if (Array.isArray(value)) return value.map(deepRedact);
  if (value && typeof value === "object") {
    const out = {};
    for (const [key, val] of Object.entries(value)) {
      if (SECRET_KEYS.has(key.toLowerCase())) {
        out[key] =
          key.toLowerCase() === "authorization" || key.toLowerCase() === "proxy-authorization"
            ? maskAuthValue(val)
            : REDACTED;
      } else if (typeof val === "string") {
        out[key] = redactString(val);
      } else {
        out[key] = deepRedact(val);
      }
    }
    return out;
  }
  if (typeof value === "string") return redactString(value);
  return value;
}

// Public entry point: deep-copy + redact a request-like record (or its
// headers/body) prior to logging or persistence.
function redactSecrets(obj) {
  if (obj == null) return obj;
  return deepRedact(obj);
}

function normalizeAttachments(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value.filter(Boolean);
  if (typeof value === "object") {
    if (Array.isArray(value.attachments)) return value.attachments.filter(Boolean);
    if (Array.isArray(value.items)) return value.items.filter(Boolean);
    return [value];
  }
  return [];
}

function normalizeAttachmentKey(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function getAttachmentField(item, names) {
  if (!item || typeof item !== "object") return "";
  const wanted = new Set(names.map(normalizeAttachmentKey));
  for (const [key, val] of Object.entries(item)) {
    if (!wanted.has(normalizeAttachmentKey(key))) continue;
    if (typeof val === "string") return val.trim();
    if (val == null) return "";
    return String(val).trim();
  }
  return "";
}

function getAttachmentMimeType(item) {
  const direct = getAttachmentField(item, ["mime_type", "mimeType", "content_type", "contentType"]);
  if (direct) return direct.toLowerCase();

  const dataUrl = getAttachmentField(item, ["data_url", "dataUrl"]);
  const match = /^data:([^;,]+)(?:;[^,]*)?,/i.exec(dataUrl);
  if (match && match[1]) return match[1].toLowerCase();

  return "";
}

function hasInlineAttachmentData(item) {
  return Boolean(
    getAttachmentField(item, ["data_url", "dataUrl"]) ||
    getAttachmentField(item, ["base64", "content_base64", "contentBase64"])
  );
}

function isSupportedImageAttachment(item) {
  if (!item || typeof item !== "object") return false;
  const mime = getAttachmentMimeType(item);
  return ALLOWED_IMAGE_MIME_TYPES.has(mime) && hasInlineAttachmentData(item);
}

function summarizeAttachments(value) {
  const attachments = normalizeAttachments(value);
  if (attachments.length === 0) return "";

  const names = [];
  for (const item of attachments.slice(0, 3)) {
    if (!item || typeof item !== "object") continue;
    const name = item.name || item.file_name || item.fileName || item.filename || item.title;
    if (name) names.push(String(name));
  }

  const noun = attachments.length === 1 ? "attachment" : "attachments";
  if (names.length > 0) {
    return `📎 ${attachments.length} ${noun}: ${names.join(", ")}`;
  }
  return `📎 ${attachments.length} ${noun}`;
}

function filterSupportedImageAttachments(value) {
  const attachments = normalizeAttachments(value);
  return attachments.filter(isSupportedImageAttachment);
}

function logBlock(title, obj) {
  console.log(`\n=== ${title} @ ${nowIso()} ===`);
  console.log(JSON.stringify(redactSecrets(obj), null, 2));
  console.log("=".repeat(title.length + 8));
}

// --------------------------------------------------------------------------
// GitHub Token Auth — introspection, caching, and request enforcement (v1.1)
//
// When GITHUB_TOKEN_AUTH=1 every /agents/* request (except /healthz) goes
// through:
//   1. Bearer extraction — missing/empty → 401 immediately.
//   2. sha256Hex(token)-keyed cache lookup (never the raw token):
//        positive hit (TTL 60 s) → return cached principal
//        negative hit (TTL 10 s) → reject 401
//   3. Online: GET {GITHUB_API_BASE_URL}/user
//        200          → principal { id, login }; cache 60 s
//        401/403      → cache-negative 10 s; reject 401
//        timeout/5xx  → reject 503 (fail CLOSED — never allow on error)
//
// The raw bearer is never logged, stored, or persisted; only sha256Hex(token)
// appears in diagnostic output. redactSecrets handles any accidental leakage.
// --------------------------------------------------------------------------

// Cache: key = sha256Hex(token).
//   positive: { principal: { id, login }, expiresAt: number }
//   negative: { principal: null,          expiresAt: number }
const _tokenCache = new Map();
const TOKEN_CACHE_POS_TTL_MS = 60_000;  // 60 s for valid tokens
const TOKEN_CACHE_NEG_TTL_MS = 10_000;  // 10 s for rejected tokens

// Introspect a bearer token against the GitHub /user endpoint.
// Returns the principal { id, login } on success, or null for invalid tokens.
// Throws on network / 5xx errors (caller maps to 503).
async function introspectToken(token) {
  const cacheKey = sha256Hex(token);
  const now = Date.now();

  const cached = _tokenCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.principal; // null means cached-invalid
  }

  let resp;
  try {
    resp = await fetch(`${GITHUB_API_BASE_URL}/user`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        "User-Agent": "copilot-sandbox-shim",
        Accept: "application/vnd.github+json",
      },
      signal: AbortSignal.timeout(5000),
    });
  } catch (err) {
    // Network error or timeout — fail closed.
    const detail = (err.name === "TimeoutError" || err.name === "AbortError")
      ? "GitHub /user introspection timed out"
      : `GitHub /user request failed: ${err.message}`;
    throw new Error(detail);
  }

  if (resp.status === 200) {
    let data;
    try { data = await resp.json(); } catch (_) { data = {}; }
    // Require a finite numeric id — missing/non-number signals an invalid identity.
    if (typeof data.id !== "number" || !Number.isFinite(data.id)) {
      _tokenCache.set(cacheKey, { principal: null, expiresAt: now + TOKEN_CACHE_NEG_TTL_MS });
      console.log(`[shim:auth] token rejected — /user response missing numeric id (sha256=${cacheKey.slice(0, 8)}…)`);
      return null;
    }
    const principal = { id: data.id, login: data.login };
    _tokenCache.set(cacheKey, { principal, expiresAt: now + TOKEN_CACHE_POS_TTL_MS });
    console.log(`[shim:auth] identity verified: login=${principal.login} id=${principal.id} (sha256=${cacheKey.slice(0, 8)}…)`);
    return principal;
  }

  if (resp.status === 401 || resp.status === 403) {
    _tokenCache.set(cacheKey, { principal: null, expiresAt: now + TOKEN_CACHE_NEG_TTL_MS });
    console.log(`[shim:auth] token rejected by GitHub (${resp.status}, sha256=${cacheKey.slice(0, 8)}…)`);
    return null;
  }

  // 5xx or other unexpected status — throw so caller returns 503.
  throw new Error(`GitHub /user responded ${resp.status} (fail closed)`);
}

// Extract the raw bearer value from an Authorization header, or null.
function extractBearer(req) {
  const authHeader = (req.headers["authorization"] || "").trim();
  const m = /^Bearer\s+(.+)$/i.exec(authHeader);
  return (m && m[1].trim()) ? m[1].trim() : null;
}

// Verify a bearer token and return a result object:
//   { ok: true,  principal: { id, login } }
//   { ok: false, status: 401|503, error: string, detail: string }
// Does NOT write to any response — callers decide how to surface failures.
async function verifyBearer(token) {
  if (!token) {
    return { ok: false, status: 401, error: "unauthorized", detail: "Bearer token required" };
  }
  try {
    const principal = await introspectToken(token);
    if (!principal) {
      return { ok: false, status: 401, error: "unauthorized", detail: "Token not recognized by GitHub" };
    }
    return { ok: true, principal };
  } catch (err) {
    console.error(`[shim:auth] introspection error: ${err.message}`);
    return { ok: false, status: 503, error: "auth_unavailable", detail: "GitHub identity check failed" };
  }
}

// Shared allowlist predicate used by both the HTTP gate (enforceAuth) and the
// WS upgrade gate.  Returns true when the allowlist is empty (open mode) or
// the principal's numeric id is present in the set.
function principalIsAllowed(principal) {
  if (GITHUB_ALLOWED_USER_IDS.size === 0) return true;
  return GITHUB_ALLOWED_USER_IDS.has(String(principal.id));
}

// Enforce auth for HTTP request/response pairs.
// Returns { ok: true, principal } or { ok: false } (response already sent).
async function enforceAuth(req, res) {
  const token = extractBearer(req);
  const result = await verifyBearer(token);
  const taskId = taskIdFromUrl(req.url);
  if (!result.ok) {
    recordAudit("auth_denied", result.principal || null, taskId);
    sendJson(res, result.status, { error: result.error, detail: result.detail });
    return result;
  }
  // Allowlist check (authz-by-identity) — only when the list is non-empty.
  if (!principalIsAllowed(result.principal)) {
    recordAudit("auth_blocked", result.principal, taskId);
    console.log(`[shim:auth] identity_not_allowed: id=${result.principal.id} login=${result.principal.login}`);
    sendJson(res, 403, { error: "identity_not_allowed", detail: "Principal id is not on the allowed list" });
    return { ok: false };
  }
  recordAudit("auth_ok", result.principal, taskId);
  return result;
}

// Return a minimal HTTP error response on a raw socket (used for WS rejections).
function socketReject(socket, statusCode, phrase) {
  try {
    socket.write(`HTTP/1.1 ${statusCode} ${phrase}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
    socket.destroy();
  } catch (_) { /* ignore */ }
}



// Forward a steered user message to the pod service (fire-and-forget, 202).
async function forwardSteerToPod(taskId, steerRecord) {
  const session = sessions.get(taskId);
  const target = podTarget(session, "/message");
  if (!target) return;
  const body = JSON.stringify({
    type: steerRecord.type || "user_message",
    content: steerRecord.content,
    external_id: steerRecord.external_id,
    attachments: steerRecord.attachments || [],
  });
  try {
    const res = await fetch(target.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...target.headers },
      body,
    });
    console.log(`[shim] forwarded steer → POST ${target.url} (status ${res.status})${target.via}`);
    persist("pod-forward", { taskId, url: target.url, via: target.mode, status: res.status });
  } catch (err) {
    console.error(`[shim] pod forward error → POST ${target.url}: ${err.message}`);
    persist("pod-forward-error", { taskId, url: target.url, error: String(err && err.message) });
  }
}

// Resolve where (and how) to reach the session's CopilotSession pod for the given
// subpath. Two modes:
//   - "router" (agent-sandbox + GATEWAY_BASE_URL): send to the Gateway/router base
//     URL with X-Sandbox-ID / X-Sandbox-Port:8080 / X-Sandbox-Namespace headers
//     (+ optional X-Sandbox-Pod-IP). The router rewrites to the pod (Part C).
//   - direct: the per-session podUrl (agent-sandbox bind fallback) or the static POD_BASE_URL.
// Returns { url, headers, mode, via } or null when no target is known.
function podTarget(session, subpath) {
  if (session && session.routeMode === "router" && session.gatewayUrl && session.sandboxId) {
    const headers = {
      "X-Sandbox-ID": session.sandboxId,
      "X-Sandbox-Namespace": session.sandboxNamespace || POD_NAMESPACE,
      // Router defaults to 8888 — CopilotSession listens on 8080, so always override.
      "X-Sandbox-Port": String(session.sandboxPort || SANDBOX_PORT),
    };
    if (session.podIP) headers["X-Sandbox-Pod-IP"] = session.podIP;
    return { url: `${session.gatewayUrl}${subpath}`, headers, mode: "router", via: " [via router]" };
  }
  const base = (session && session.podUrl) || POD_BASE_URL;
  if (!base) return null;
  return { url: `${base}${subpath}`, headers: {}, mode: "direct", via: "" };
}

// Pull new events from the pod and append them to the session buffer, deduped
// by event id. Advances the session's last-seen pod timestamp. Returns true when
// the poll succeeded (HTTP 2xx, including an idle 200 with no new events) and
// false on a non-2xx response or a fetch/connect failure, so the poller can apply
// error backoff and zombie detection without tearing down healthy idle sessions.
async function pollPodEvents(taskId) {
  const session = sessions.get(taskId);
  if (!session) return true;

  const since = session._lastPodSeen;
  const subpath = `/events${since ? `?since=${encodeURIComponent(since)}` : ""}`;
  const target = podTarget(session, subpath);
  if (!target) return true;
  const url = target.url;
  try {
    const res = await fetch(url, { method: "GET", headers: target.headers });
    if (!res.ok) {
      console.warn(`[shim] pod poll ${res.status} for ${url}`);
      return false;
    }
    const payload = await res.json();
    const events = Array.isArray(payload && payload.events) ? payload.events : [];
    if (events.length === 0) return true;

    let appended = 0;
    const appendedTypes = [];
    let pendingRealModel = null;
    for (const evt of events) {
      if (!evt || typeof evt !== "object" || !evt.id) continue;
      if (session._seenPodEventIds.has(evt.id)) continue;
      session._seenPodEventIds.add(evt.id);
      // Track the latest timestamp so the next poll only asks for newer events —
      // do this even for events we choose not to render, so `since` advances.
      if (typeof evt.timestamp === "string" && (!session._lastPodSeen || evt.timestamp > session._lastPodSeen)) {
        session._lastPodSeen = evt.timestamp;
      }
      // Drop the pod's user.message echo. The shim synthesizes its own
      // schema-correct user.message in handleSteer (no `source`, so the CLI
      // renders it as a genuine user bubble) the moment the steer arrives —
      // before the pod round-trip — so forwarding the pod's duplicate would
      // double-render the same typed message.
      if (evt.type === "user.message") continue;
      // Learn the REAL model the SDK is using (Bug 2) from assistant.usage.
      if (evt.type === "assistant.usage" && evt.data && evt.data.model) {
        pendingRealModel = evt.data.model;
      }
      // Issue A: enrich the pod's "session bound" marker with cluster identity so
      // the CLI status line shows where the sandbox is running. Single ASCII line.
      if (evt.type === "session.info" && evt.data && evt.data.message === "session bound") {
        evt.data.message = `session bound · cluster=${CLUSTER_NAME} · region=${CLUSTER_REGION} · ns=${POD_NAMESPACE} · sandbox=${session.sandboxId || session.claimName || "?"} · isolation=${CLUSTER_ISOLATION}`;
      }
      // _lastPodSeen above is captured from the pod's ORIGINAL timestamp (pod
      // clock) and drives the pod-side `?since=` cursor. pushEvent then re-stamps
      // this event into the shim clock domain for the CLI-visible buffer.
      pushEvent(session, evt);
      appended++;
      if (evt.type) appendedTypes.push(evt.type);
    }
    if (pendingRealModel) recordRealModel(taskId, pendingRealModel);
    if (appended > 0) {
      console.log(`[shim] pod poll: appended ${appended} event(s) for task ${taskId} (buffer=${session.events.length})`);
      persist("pod-poll", { taskId, appended, bufferSize: session.events.length });
      // Debug: summarise what types came back so the CLI shows it (gated; OFF by default).
      if (SHIM_DEBUG_EVENTS) {
        const typeSummary = [...new Set(appendedTypes)].join(", ");
        pushEvent(session, {
          id: `evt-dbg-poll-${uuidv4().replace(/-/g,"").slice(0,12)}`,
          timestamp: new Date().toISOString(),
          parentId: null,
          type: "session.info",
          data: { message: `🔄 SDK replied: ${appended} event(s) [${typeSummary}]` },
        });
      }
    }
    return true;
  } catch (err) {
    console.error(`[shim] pod poll error → GET ${url}: ${err.message}`);
    return false;
  }
}

// Tear down a poller whose sandbox is gone (zombie). Lighter than cleanupSession:
// it stops the timer and drops the in-memory session, but deliberately does NOT
// delete the SandboxClaim. During a router-wide outage every poller fails at once,
// so deleting claims here would mass-destroy live users' sandboxes. Reclaiming the
// claim is left to the normal lifecycle / reconciler.
function stopZombiePoller(taskId, reason) {
  const session = sessions.get(taskId);
  if (!session) return;
  if (session._podPoller) {
    clearTimeout(session._podPoller);
    clearInterval(session._podPoller);
    session._podPoller = null;
  }
  sessions.delete(taskId);
  console.warn(`[shim] zombie poller stopped for task ${taskId} (${reason}); session dropped from memory (claim left intact)`);
  persist("zombie-poller-stopped", { taskId, reason });
}

// Start the per-session background poller (idempotent).
//
// Self-rescheduling setTimeout loop (not a fixed setInterval) so the cadence can
// react to failures: each successful poll reschedules at the base interval, while
// each failure backs off exponentially up to POD_POLL_MAX_BACKOFF_MS. This keeps
// happy-path latency at POD_POLL_INTERVAL_MS but stops a failing poller from
// hammering the sandbox-router. After POD_POLL_MAX_FAILURES consecutive failures
// the poller is treated as a zombie and torn down.
function startPodPoller(taskId, podUrl) {
  const session = sessions.get(taskId);
  if (!session) return;
  // Store per-session pod URL if a new one was supplied.
  if (podUrl) session.podUrl = podUrl;
  // Resolve the effective target via podTarget so router mode (no podUrl) works too.
  const target = podTarget(session, "/events");
  if (!target) return;
  if (session._podPoller) return;
  session._pollFailures = 0;
  session._pollBackoffMs = POD_POLL_INTERVAL_MS;
  console.log(`[shim] starting pod poller for task ${taskId} every ${POD_POLL_INTERVAL_MS}ms → ${target.url}${target.via}`);

  const tick = async () => {
    const live = sessions.get(taskId);
    if (!live || live._podPoller === null) return;
    let ok = true;
    try {
      ok = await pollPodEvents(taskId);
    } catch (err) {
      ok = false;
      console.error(`[shim] pod poller tick error: ${err && err.message}`);
    }
    // The session may have been torn down (cleanup/zombie) during the await.
    const after = sessions.get(taskId);
    if (!after || after._podPoller === null) return;
    if (ok) {
      after._pollFailures = 0;
      after._pollBackoffMs = POD_POLL_INTERVAL_MS;
    } else {
      after._pollFailures = (after._pollFailures || 0) + 1;
      if (after._pollFailures >= POD_POLL_MAX_FAILURES) {
        stopZombiePoller(taskId, `${after._pollFailures} consecutive poll failures`);
        return;
      }
      after._pollBackoffMs = Math.min((after._pollBackoffMs || POD_POLL_INTERVAL_MS) * 2, POD_POLL_MAX_BACKOFF_MS);
      console.warn(`[shim] pod poll backing off for task ${taskId} → ${after._pollBackoffMs}ms (failure ${after._pollFailures}/${POD_POLL_MAX_FAILURES})`);
    }
    after._podPoller = setTimeout(tick, after._pollBackoffMs);
    if (typeof after._podPoller.unref === "function") after._podPoller.unref();
  };

  session._podPoller = setTimeout(tick, POD_POLL_INTERVAL_MS);
  // Don't keep the event loop alive solely for the poller.
  if (typeof session._podPoller.unref === "function") session._podPoller.unref();
}

// --------------------------------------------------------------------------
// Kubernetes helpers (K8S_MODE only) — zero external deps, built-in https
// --------------------------------------------------------------------------

// Generic K8s API request using in-cluster service account credentials.
function k8sRequest(method, apiPath, body) {
  return new Promise((resolve, reject) => {
    const host = process.env.KUBERNETES_SERVICE_HOST;
    const port = process.env.KUBERNETES_SERVICE_PORT || "443";
    if (!host) {
      return reject(new Error("KUBERNETES_SERVICE_HOST not set — not running in-cluster?"));
    }
    let token = "";
    let caCert = null;
    try {
      token = fs.readFileSync("/var/run/secrets/kubernetes.io/serviceaccount/token", "utf8").trim();
      caCert = fs.readFileSync("/var/run/secrets/kubernetes.io/serviceaccount/ca.crt");
    } catch (err) {
      return reject(new Error(`k8s credentials unavailable: ${err.message}`));
    }
    const bodyStr = body ? JSON.stringify(body) : null;
    const options = {
      hostname: host,
      port: parseInt(port, 10),
      path: apiPath,
      method,
      ca: caCert,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        ...(bodyStr ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(bodyStr) } : {}),
      },
    };
    const req = https.request(options, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        let parsed;
        try { parsed = JSON.parse(raw); } catch (_) { parsed = raw; }
        if (res.statusCode < 200 || res.statusCode >= 300) {
          return reject(new Error(`K8s API ${method} ${apiPath} → ${res.statusCode}: ${raw.slice(0, 512)}`));
        }
        resolve(parsed);
      });
    });
    req.on("error", reject);
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

// Clean up a session: stop poller, delete K8s resources, remove from map.
function cleanupSession(taskId) {
  const session = sessions.get(taskId);
  if (!session) return;
  if (session._podPoller) {
    clearTimeout(session._podPoller);
    clearInterval(session._podPoller);
    session._podPoller = null;
  }
  // agent-sandbox teardown: delete the SandboxClaim — the controllers GC the
  // Sandbox/Pod/Service. There is NO bind Secret to GC (hash-in-annotation model).
  if (session.claimName) {
    deleteSandboxClaim(session.claimName).catch((err) =>
      console.error(`[shim:k8s] cleanupSession deleteSandboxClaim error: ${err.message}`)
    );
  }
  sessions.delete(taskId);
  console.log(`[shim] session ${taskId} cleaned up`);
}

// --------------------------------------------------------------------------
// agent-sandbox backend — claim + late-bind flow (the only Kubernetes backend).
// Implements docs/k8s/bind-delivery.md §5: mint a single-use token T (memory
// only), set H=base64(SHA-256(T)) on a SandboxClaim annotation, wait for the
// adopted warm pod, then POST /bind DIRECT shim→pod with Authorization: Bearer T.
// --------------------------------------------------------------------------

// base64(SHA-256(t)) over the UTF-8 bytes of the token STRING — must match the
// pod's CopilotSessionService.VerifyBindToken (UTF-8 bytes of the bearer value).
function sha256Base64(t) {
  return crypto.createHash("sha256").update(t, "utf8").digest("base64");
}

const SANDBOXCLAIMS_PATH = `/apis/${SANDBOX_API_GROUP}/${SANDBOX_API_VERSION}/namespaces/${POD_NAMESPACE}/sandboxclaims`;

// Create the SandboxClaim carrying the bind-token HASH (never the raw token) and
// the claim-name annotation. No spec.env (rejected on warm pools). Returns the
// created object.
async function createSandboxClaim(claimName, tokenHash) {
  // Build provider annotations so the pod can read the LLM source config.
  const providerAnnotations = {};
  if (llmConfig.source !== "github-copilot") {
    providerAnnotations["copilot.github.com/llm-source"] = llmConfig.source;
    if (llmConfig.source === "foundry") {
      if (llmConfig.foundry.type)    providerAnnotations["copilot.github.com/llm-provider-type"]    = llmConfig.foundry.type;
      if (llmConfig.foundry.baseUrl) providerAnnotations["copilot.github.com/llm-base-url"]          = llmConfig.foundry.baseUrl;
      if (llmConfig.foundry.model)   providerAnnotations["copilot.github.com/llm-model"]             = llmConfig.foundry.model;
      if (llmConfig.foundry.wireApi) providerAnnotations["copilot.github.com/llm-wire-api"]          = llmConfig.foundry.wireApi;
    } else if (llmConfig.source === "aks-ai-manager") {
      if (llmConfig.aksAiManager.endpoint) providerAnnotations["copilot.github.com/llm-base-url"] = llmConfig.aksAiManager.endpoint;
      if (llmConfig.aksAiManager.model)    providerAnnotations["copilot.github.com/llm-model"]    = llmConfig.aksAiManager.model;
    }
  }
  const manifest = {
    apiVersion: `${SANDBOX_API_GROUP}/${SANDBOX_API_VERSION}`,
    kind: "SandboxClaim",
    metadata: { name: claimName, namespace: POD_NAMESPACE },
    spec: {
      sandboxTemplateRef: { name: SANDBOX_TEMPLATE_NAME },
      warmpool: WARMPOOL,
      additionalPodMetadata: {
        annotations: {
          [ANNOT_TOKEN_HASH]: tokenHash,
          [ANNOT_CLAIM]: claimName,
          ...providerAnnotations,
        },
      },
    },
  };
  console.log(`[shim:claim] POST ${SANDBOXCLAIMS_PATH} (SandboxClaim ${claimName}, warmpool=${WARMPOOL}, llm-source=${llmConfig.source})`);
  return k8sRequest("POST", SANDBOXCLAIMS_PATH, manifest);
}

// Extract { ready, podIP, serviceFQDN, sandboxId } from a SandboxClaim object.
// Tolerant of status-shape variation across the claim/sandbox status surfaces.
function readClaimStatus(claim) {
  const status = (claim && claim.status) || {};
  // agent-sandbox v0.4.6 (group extensions.agents.x-k8s.io/v1alpha1) surfaces the
  // adopted pod under `status.sandbox` (confirmed live: `status.sandbox.podIPs[0]`
  // is the pod IP and `status.sandbox.name` is the Sandbox/Service name). Older/
  // alternate shapes used `status.sandboxStatus.*` or top-level `status.*`; keep
  // those as ordered fallbacks so the shim is tolerant of status-shape variation.
  const sandbox = status.sandbox || {};
  const sb = status.sandboxStatus || {};
  const conditions = Array.isArray(status.conditions) ? status.conditions : [];
  const ready = conditions.some((c) => c && c.type === "Ready" && c.status === "True");
  // Resolve the pod IP in order: status.sandbox.podIPs → status.sandboxStatus.podIPs
  // → status.podIPs. Each entry may be a bare string or an { ip } object.
  const podIPs = sandbox.podIPs || sb.podIPs || status.podIPs || [];
  const podIP = Array.isArray(podIPs) && podIPs.length > 0
    ? (typeof podIPs[0] === "string" ? podIPs[0] : podIPs[0] && podIPs[0].ip)
    : null;
  const serviceFQDN = sandbox.serviceFQDN || sb.serviceFQDN || status.serviceFQDN || null;
  // X-Sandbox-ID is the Sandbox (Service) name; read it from status.sandbox.name
  // first, then the legacy locations.
  const sandboxId = sandbox.name || sb.sandboxName || status.sandboxName ||
    (status.sandboxRef && status.sandboxRef.name) || null;
  return { ready, podIP, serviceFQDN, sandboxId };
}

// Poll the SandboxClaim until its Ready condition is True (or timeout). Returns
// the resolved { podIP, serviceFQDN, sandboxId }.
function waitForClaimReady(claimName, timeoutMs = CLAIM_READY_TIMEOUT_MS) {
  const apiPath = `${SANDBOXCLAIMS_PATH}/${claimName}`;
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    function poll() {
      k8sRequest("GET", apiPath, null)
        .then((claim) => {
          const s = readClaimStatus(claim);
          if (s.ready && (s.podIP || s.serviceFQDN)) {
            console.log(`[shim:claim] ${claimName} Ready (podIP=${s.podIP || "-"} fqdn=${s.serviceFQDN || "-"} sandbox=${s.sandboxId || "-"})`);
            return resolve(s);
          }
          if (Date.now() >= deadline) {
            return reject(new Error(`timeout waiting for SandboxClaim ${claimName} to become Ready`));
          }
          setTimeout(poll, 2000);
        })
        .catch((err) => {
          if (Date.now() >= deadline) return reject(err);
          console.warn(`[shim:claim] waitForClaimReady GET error (retrying): ${err.message}`);
          setTimeout(poll, 2000);
        });
    }
    poll();
  });
}

// Delete the SandboxClaim (best-effort; swallow 404). The controllers GC the rest.
async function deleteSandboxClaim(claimName) {
  try {
    await k8sRequest("DELETE", `${SANDBOXCLAIMS_PATH}/${claimName}`, null);
    console.log(`[shim:claim] deleted SandboxClaim ${claimName}`);
  } catch (err) {
    if (err.message && err.message.includes("404")) {
      console.log(`[shim:claim] SandboxClaim ${claimName} already gone (404)`);
    } else {
      throw err;
    }
  }
}

// POST /bind DIRECT shim→pod on :8080 with Authorization: Bearer T. Retries on
// 503 (hash annotation not projected yet) with bounded backoff. Treats 401/409/
// 410 as a security incident (caller tears the claim down). NEVER logs T or the
// github_token. Returns true on 200 (bound).
async function bindPodDirect(addr, token, bindBody) {
  const url = `http://${addr}:${SANDBOX_PORT}/bind`;
  const body = JSON.stringify(bindBody);
  for (let attempt = 1; attempt <= BIND_MAX_ATTEMPTS; attempt++) {
    let res;
    try {
      res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body,
      });
    } catch (err) {
      // Pod/DNS may be a touch too fresh right after adoption — retry briefly.
      if (attempt >= BIND_MAX_ATTEMPTS) {
        throw new Error(`/bind transport error after ${attempt} attempts: ${err.message}`);
      }
      const wait = Math.min(BIND_RETRY_BASE_MS * attempt, BIND_RETRY_MAX_MS);
      console.warn(`[shim:bind] ${url} transport error (attempt ${attempt}/${BIND_MAX_ATTEMPTS}): ${err.message} — retry in ${wait}ms`);
      await delay(wait);
      continue;
    }

    if (res.status === 200) {
      console.log(`[shim:bind] bound OK → ${url} (attempt ${attempt})`);
      return true;
    }
    if (res.status === 503) {
      const wait = Math.min(BIND_RETRY_BASE_MS * attempt, BIND_RETRY_MAX_MS);
      console.log(`[shim:bind] 503 not-ready (hash not projected) — retry ${attempt}/${BIND_MAX_ATTEMPTS} in ${wait}ms`);
      await delay(wait);
      continue;
    }
    // 401 (bad token) / 409 (already bound) / 410 (token used) / 400 / 422 — do
    // not retry. Surface as an incident; the body is logged WITHOUT secrets.
    let detail = "";
    try { detail = (await res.text()).slice(0, 256); } catch (_) { /* ignore */ }
    throw new Error(`/bind rejected ${res.status} (security incident — claim torn down): ${redactSecrets(detail)}`);
  }
  throw new Error(`/bind not ready after ${BIND_MAX_ATTEMPTS} attempts (claim never projected the token hash)`);
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Allocate a warm pod via SandboxClaim and late-bind it. On success, configures
// the session for router-mode (Part C) traffic and starts the poller. The raw
// token T lives only in this function's scope and is scrubbed before returning.
async function allocateViaSandboxClaim(taskId, opts) {
  const safeId = taskId.replace(/-/g, "").slice(0, 16).toLowerCase();
  const claimName = `sandboxclaim-${safeId}`;

  // 1–2. Mint T (memory only) + hash. T is NEVER logged or persisted.
  let token = crypto.randomBytes(32).toString("base64url");
  const tokenHash = sha256Base64(token);

  // 3. Create the SandboxClaim carrying H + claim-name annotations.
  await createSandboxClaim(claimName, tokenHash);
  // Record the claim name immediately so teardown always deletes it.
  const sess0 = sessions.get(taskId);
  if (sess0) sess0.claimName = claimName;

  try {
    // 4. Wait for the adopted warm pod's address.
    const status = await waitForClaimReady(claimName);
    const addr = status.podIP || status.serviceFQDN;
    if (!addr) throw new Error(`SandboxClaim ${claimName} Ready but exposed no podIP/serviceFQDN`);
    const sandboxId = status.sandboxId || claimName;

    // 5. POST /bind DIRECT shim→pod (never via the router — bind-contract T5).
    const bindBody = {
      session_id: opts.sessionId,
      task_id: taskId,
      claim_name: claimName,
      github_token: opts.githubToken,
      repository: { owner: opts.repoOwner || "", name: opts.repoName || "" },
    };
    if (opts.branch) bindBody.branch = opts.branch;
    if (opts.problemStatement) bindBody.problem_statement = opts.problemStatement;
    if (opts.initialPrompt) bindBody.initial_prompt = opts.initialPrompt;
    if (Array.isArray(opts.skills) && opts.skills.length > 0) bindBody.skills = opts.skills;
    const mcpServers = getMcpServersFromConfig(opts.mcpConfig);
    if (Object.keys(mcpServers).length > 0) bindBody.mcp_servers = mcpServers;

    const sessPreBind = sessions.get(taskId);
    if (sessPreBind) sessPreBind._bindStarted = true;
    await bindPodDirect(addr, token, bindBody);

    // 6. Configure the session for post-bind traffic. /message + /events route
    //    through the Gateway→router when GATEWAY_BASE_URL is set (Part C); else
    //    fall back to the direct pod address (bootstrap).
    const sess = sessions.get(taskId);
    if (sess) {
      sess.safeId = safeId;
      sess.sandboxNamespace = POD_NAMESPACE;
      sess.sandboxPort = SANDBOX_PORT;
      sess.sandboxId = sandboxId;
      sess.podIP = status.podIP || null;
      if (GATEWAY_BASE_URL) {
        sess.routeMode = "router";
        sess.gatewayUrl = GATEWAY_BASE_URL;
        console.log(`[shim:claim] session ${taskId} routed via Gateway ${GATEWAY_BASE_URL} (X-Sandbox-ID=${sandboxId}, X-Sandbox-Port=${SANDBOX_PORT})`);
      } else {
        sess.routeMode = "direct";
        sess.podUrl = `http://${addr}:${SANDBOX_PORT}`;
        console.log(`[shim:claim] session ${taskId} routed DIRECT to ${sess.podUrl} (no GATEWAY_BASE_URL)`);
      }
    }
    startPodPoller(taskId);

    // Inject a session.info debug event so the CLI shows bind confirmation
    // (gated; OFF by default to keep the TUI clean).
    const boundSess = sessions.get(taskId);
    if (boundSess && SHIM_DEBUG_EVENTS) {
      pushEvent(boundSess, {
        id: `evt-bound-${uuidv4().replace(/-/g,"").slice(0,12)}`,
        timestamp: new Date().toISOString(),
        parentId: null,
        type: "session.info",
        data: {
          message: `🔗 Bound: pod=${sandboxId} repo=${opts.repoOwner||"(none)"}/${opts.repoName||"(none)"} route=${GATEWAY_BASE_URL ? "router" : "direct"}`,
        },
      });
    }

    return { claimName, sandboxId, addr };
  } finally {
    // Scrub T from memory regardless of outcome.
    token = null;
  }
}


// --------------------------------------------------------------------------

function sendJson(res, status, body) {
  const data = JSON.stringify(body, null, 2);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(data),
  });
  res.end(data);
}

// --------------------------------------------------------------------------
// Ownership helpers (v1.1) — only active when principal is non-null (i.e.,
// GITHUB_TOKEN_AUTH=1). When principal is null (auth disabled), all checks
// pass so the existing local/stub dev flow is completely unchanged.
//
// NOTE: ownership is stored in-memory alongside the session. It is lost on
// shim restart — acceptable for the trial. Persistence is a follow-up task.
// --------------------------------------------------------------------------

// Count tasks currently owned by a given principal (for the cap check).
function countActiveTasks(principalId) {
  let count = 0;
  for (const session of sessions.values()) {
    if (session.owner === principalId) count++;
  }
  return count;
}

// Verify that `principal` may access `session` for `taskId`.
// Returns true (proceed) or false (response already sent — caller must return).
//   - principal null  → auth disabled → always allow (preserves stub-dev flow).
//   - session null    → 404.
//   - wrong owner     → 403.
//   - owner null on the session (created before auth was enabled) → allow.
function checkOwnership(res, session, taskId, principal) {
  if (!principal) return true; // auth disabled
  if (!session) {
    sendJson(res, 404, { error: "not_found", detail: `task ${taskId} not found` });
    return false;
  }
  if (session.owner !== null && session.owner !== undefined && session.owner !== principal.id) {
    sendJson(res, 403, { error: "forbidden", detail: "task belongs to a different principal" });
    return false;
  }
  return true;
}


function matchPath(url) {
  const p = (url || "").split("?")[0].replace(/\/+$/, "");
  // GET /healthz — liveness/readiness probe
  if (p === "/healthz") return { route: "healthz" };
  // POST /[agents/]tasks           → allocation
  if (/^\/(agents\/)?tasks$/.test(p)) return { route: "allocate" };
  // POST /[agents/]tasks/{id}/inject
  const injectM = p.match(/^\/(agents\/)?tasks\/([^/]+)\/inject$/);
  if (injectM) return { route: "inject", taskId: injectM[2] };
  // GET  /[agents/]tasks/{id}/events
  const evtM = p.match(/^\/(agents\/)?tasks\/([^/]+)\/events$/);
  if (evtM) return { route: "events", taskId: evtM[2] };
  // POST /[agents/]tasks/{id}/steer
  const steerM = p.match(/^\/(agents\/)?tasks\/([^/]+)\/steer$/);
  if (steerM) return { route: "steer", taskId: steerM[2] };
  // GET  /[agents/]tasks/{id}/rpc/{reqId}  — must be checked before bare /rpc
  const rpcResultM = p.match(/^\/(agents\/)?tasks\/([^/]+)\/rpc\/([^/]+)$/);
  if (rpcResultM) return { route: "rpcResult", taskId: rpcResultM[2], reqId: rpcResultM[3] };
  // POST /[agents/]tasks/{id}/rpc
  const rpcM = p.match(/^\/(agents\/)?tasks\/([^/]+)\/rpc$/);
  if (rpcM) return { route: "rpc", taskId: rpcM[2] };
  // GET  /[agents/]tasks/{id}      — must be after all /tasks/{id}/… patterns
  const taskM = p.match(/^\/(agents\/)?tasks\/([^/]+)$/);
  if (taskM) return { route: "getTask", taskId: taskM[2] };
  return { route: "catchall" };
}

// GET /[agents/]tasks/{id}  (shim v0.6)
function handleGetTask(req, res, taskId, requestRecord, principal) {
  const session = sessions.get(taskId);
  if (!checkOwnership(res, session, taskId, principal)) return;
  const ts = nowIso();
  const staleAt = new Date(Date.now() + 60 * 60 * 1000).toISOString(); // 1 h from now
  const body = session
    ? {
        id: taskId,
        name: "Kubernetes sandbox session",
        state: "running",
        created_at: session.createdAt,
        updated_at: ts,
        stale_at: staleAt,
        sharing_status: "private",
        sessions: [{ id: session.sessionId }],
        agent_collaborators: [],
        artifacts: [],
      }
    : {
        id: taskId,
        name: "Kubernetes sandbox session",
        state: "running",
        created_at: ts,
        updated_at: ts,
        stale_at: staleAt,
        sharing_status: "private",
        sessions: [],
        agent_collaborators: [],
        artifacts: [],
      };
  console.log(`[shim] GET /tasks/${taskId} → task object (state=${body.state})`);
  persist("get-task", { taskId, request: requestRecord, response: body });
  sendJson(res, 200, body);
}

function handleCreateTask(req, res, parsedBody, rawBody, requestRecord, principal) {
  const valid =
    parsedBody &&
    (Array.isArray(parsedBody.repositories) ||
      (parsedBody.compute && typeof parsedBody.compute === "object"));

  if (!valid) {
    console.log(
      `[shim] POST ${req.url} — body missing 'repositories' array or 'compute' object; responding 400`
    );
    persist("task-create-invalid", { request: requestRecord });
    sendJson(res, 400, {
      error: "invalid request body",
      detail: "expected { repositories: [...] } or { compute: { scope } }",
    });
    return;
  }

  // Per-principal concurrent task cap (GITHUB_TOKEN_AUTH only).
  if (principal) {
    const active = countActiveTasks(principal.id);
    if (active >= MAX_TASKS_PER_PRINCIPAL) {
      console.log(`[shim:auth] task cap reached for principal ${principal.id} (active=${active}/${MAX_TASKS_PER_PRINCIPAL})`);
      sendJson(res, 429, {
        error: "too_many_tasks",
        detail: `concurrent task limit of ${MAX_TASKS_PER_PRINCIPAL} reached`,
      });
      return;
    }
  }

  const id = uuidv4();
  const ts = nowIso();
  const sessionId = uuidv4();
  const response = {
    id,
    name: "Kubernetes sandbox session",
    state: "running",
    created_at: ts,
    updated_at: ts,
    sessions: [{ id: sessionId }],
  };
  // Echo compute scope back too if that was the input shape.
  if (parsedBody.compute) response.compute = parsedBody.compute;
  if (parsedBody.repositories) response.repositories = parsedBody.repositories;

  // Create the in-memory session and bootstrap its events.
  const startTime = ts;
  const shortId = id.slice(0, 8);
  sessions.set(id, {
    taskId: id,
    sessionId,
    createdAt: ts,
    // Ownership (v1.1): stable principal.id (GitHub numeric user id) when
    // GITHUB_TOKEN_AUTH=1; null means "any principal may access" (auth disabled
    // or task pre-dates auth). In-memory only — lost on restart (follow-up).
    owner: principal ? principal.id : null,
    // Owner's GitHub login (admin v1.3) — display-only, paired with owner id.
    ownerLogin: principal ? principal.login : null,
    // Caller's raw bearer token — used by session.model.list to hit the
    // Copilot models API without shelling out to `gh`.  In-memory only.
    githubToken: extractBearer(req) || "",
    events: [],
    steers: [],
    // Session mode (shim v1.x): "chat" by default; toggled via session.mode.set.
    mode: null,
    // Blanket permission policy set via session.permissions.setAllowAll.
    allowAllPermissions: null,
    // Optional client-provided Copilot skills payload (name + full SKILL.md text).
    skills: normalizeInjectedSkills(parsedBody && parsedBody.skills),
    // Optional client-provided MCP configuration in .mcp.json-compatible shape.
    mcpConfig: normalizeMcpConfig(parsedBody && (parsedBody.mcp_config ?? parsedBody.mcp_servers)),
    // Set true once session.shutdown/session.destroy is invoked.
    terminated: false,
    // Pod-mode bookkeeping (shim v0.4): dedup set + last-seen pod timestamp.
    _seenPodEventIds: new Set(),
    _lastPodSeen: null,
    // Single-clock watermark for the CLI-visible buffer (see pushEvent). Tracks
    // the last shim-clock timestamp assigned so every appended event is strictly
    // increasing in ONE clock domain, regardless of which clock produced it.
    _lastBufferTs: null,
    _podPoller: null,
    // Reconnect tracking (shim v0.7): inject session.resume once on second connect.
    _firstPollDone: false,
    _resumeInjected: false,
    // K8s mode (shim v0.8): per-session pod URL and safe session ID for cleanup.
    podUrl: null,
    safeId: null,
    _bindStarted: false,
    // agent-sandbox backend (shim v0.9): SandboxClaim name + router addressing.
    claimName: null,
    routeMode: null,
    gatewayUrl: null,
    sandboxId: null,
    sandboxNamespace: null,
    sandboxPort: null,
    podIP: null,
  });
  sessions.get(id).events = [];
  {
    const bootSess = sessions.get(id);
    pushEvent(bootSess, {
      id: `evt-start-${shortId}`,
      timestamp: startTime,
      parentId: null,
      type: "session.start",
      data: {
        sessionId,
        version: 1,
        producer: "remote-session",
        copilotVersion: "unknown",
        startTime,
      },
    });
    pushEvent(bootSess, {
      id: `evt-idle-${shortId}`,
      timestamp: nowIso(),
      parentId: `evt-start-${shortId}`,
      type: "session.idle",
      data: {},
    });
  }

  console.log("\n" + "*".repeat(60));
  console.log(`[shim] >>> CLOUD TASK ALLOCATED <<<`);
  console.log(`[shim] >>> SESSION ID: ${id}`);
  console.log(`[shim] >>> internal sessionId: ${sessionId}`);
  console.log(`[shim] >>> agent-slug: ${req.headers["x-copilot-agent-slug"] || "(none)"}`);
  console.log(`[shim] >>> bootstrapped ${sessions.get(id).events.length} events (session.start + session.idle)`);
  console.log("*".repeat(60) + "\n");

  // K8s mode: allocate a warm pod via agent-sandbox SandboxClaim + late-bind.
  if (K8S_MODE) {
    // Extract GitHub token from Authorization header.
    const authHeader = req.headers["authorization"] || req.headers["Authorization"] || "";
    const githubToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    let repoOwner = "";
    let repoName = "";
    if (Array.isArray(parsedBody.repositories) && parsedBody.repositories.length > 0) {
      repoOwner = parsedBody.repositories[0].owner || "";
      repoName = parsedBody.repositories[0].name || "";
    } else if (parsedBody.compute && typeof parsedBody.compute.scope === "string") {
      const parts = parsedBody.compute.scope.split("/");
      repoOwner = parts[0] || "";
      repoName = parts[1] || "";
    }

    // Allocate a warm pod via SandboxClaim + late-bind (hash-in-annotation).
    const branch = parsedBody.branch || (Array.isArray(parsedBody.repositories) && parsedBody.repositories[0] && parsedBody.repositories[0].branch) || "";
    allocateViaSandboxClaim(id, {
      sessionId,
      githubToken,
      repoOwner,
      repoName,
      branch,
      problemStatement: parsedBody.problem_statement || "",
      initialPrompt: parsedBody.initial_prompt || "",
      skills: sessions.get(id).skills || [],
      mcpConfig: sessions.get(id).mcpConfig || null,
    })
      .then(({ claimName, sandboxId, addr }) => {
        console.log(`[shim] agent-sandbox ready for task ${id} → claim=${claimName} sandbox=${sandboxId} addr=${addr}`);
      })
      .catch((err) => {
        console.error(`[shim] agent-sandbox allocate failed for task ${id}: ${err.message}`);
        // Tear the claim down on any bind incident; never reuse the pod.
        const sess = sessions.get(id);
        if (sess && sess.claimName) {
          deleteSandboxClaim(sess.claimName).catch((e) =>
            console.error(`[shim:claim] teardown after failure error: ${e.message}`)
          );
        }
      });
  } else if (POD_BASE_URL) {
    startPodPoller(id);
  }

  persist("task-create", { sessionId: id, request: requestRecord, response });
  sendJson(res, 201, response);
}

function normalizeInjectedSkills(skills) {
  if (!Array.isArray(skills)) return [];
  return skills
    .filter((item) => item && typeof item === "object")
    .map((item) => ({
      name: typeof item.name === "string" ? item.name : "",
      content: typeof item.content === "string" ? item.content : "",
    }))
    .filter((item) => item.name && item.content)
    .slice(0, 50);
}

function normalizeMcpConfig(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const servers =
    value.servers && typeof value.servers === "object" && !Array.isArray(value.servers)
      ? value.servers
      : value;
  return servers && typeof servers === "object" && !Array.isArray(servers)
    ? { servers }
    : null;
}

function getMcpServersFromConfig(mcpConfig) {
  if (!mcpConfig || typeof mcpConfig !== "object") return {};
  const servers = mcpConfig.servers;
  return servers && typeof servers === "object" && !Array.isArray(servers) ? servers : {};
}

function firstSkillLine(content, fallback) {
  if (typeof content !== "string" || !content) return fallback;
  const first = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  if (!first) return fallback;
  return first.replace(/^#\s*/, "") || fallback;
}

function readLocalSkillsFromDir(dirPath) {
  const out = [];
  try {
    if (!dirPath || !fs.existsSync(dirPath)) return out;
    for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const skillFile = path.join(dirPath, entry.name, "SKILL.md");
      if (!fs.existsSync(skillFile)) continue;
      const content = fs.readFileSync(skillFile, "utf8");
      out.push({ name: entry.name, content });
    }
  } catch (err) {
    console.warn(`[shim] failed reading local skills from ${dirPath}: ${err.message}`);
  }
  return out;
}

function listSessionSkills(session) {
  const merged = new Map();
  for (const skill of normalizeInjectedSkills(session && session.skills)) {
    merged.set(skill.name, { name: skill.name, description: firstSkillLine(skill.content, skill.name) });
  }

  if (!K8S_MODE) {
    const home = process.env.HOME || process.env.USERPROFILE || "";
    const localSources = [
      home ? path.join(home, ".copilot", "skills") : "",
      path.join(process.cwd(), ".copilot", "skills"),
    ];
    for (const dirPath of localSources) {
      for (const skill of readLocalSkillsFromDir(dirPath)) {
        if (!merged.has(skill.name)) {
          merged.set(skill.name, { name: skill.name, description: firstSkillLine(skill.content, skill.name) });
        }
      }
    }
  }

  return Array.from(merged.values());
}

function readLocalMcpConfig() {
  const home = process.env.HOME || process.env.USERPROFILE || "";
  const candidates = [
    home ? path.join(home, ".mcp.json") : "",
    path.join(process.cwd(), ".mcp.json"),
  ].filter(Boolean);

  for (const filePath of candidates) {
    try {
      if (!fs.existsSync(filePath)) continue;
      const parsed = tryParseJson(fs.readFileSync(filePath, "utf8"));
      const normalized = normalizeMcpConfig(parsed);
      if (normalized) return normalized;
    } catch (err) {
      console.warn(`[shim] failed reading local MCP config from ${filePath}: ${err.message}`);
    }
  }
  return null;
}

function listSessionMcpServers(session) {
  const sessionServers = getMcpServersFromConfig(session && session.mcpConfig);
  if (K8S_MODE) return sessionServers;
  const localServers = getMcpServersFromConfig(readLocalMcpConfig());
  return { ...localServers, ...sessionServers };
}

function handleInject(req, res, taskId, parsedBody, requestRecord, principal) {
  const session = sessions.get(taskId);
  if (!checkOwnership(res, session, taskId, principal)) return;
  if (!session) return;

  if (!parsedBody || typeof parsedBody !== "object" || Array.isArray(parsedBody)) {
    sendJson(res, 400, { error: "invalid request body", detail: "expected JSON object" });
    return;
  }

  if (K8S_MODE && (session._bindStarted || session.routeMode || session.podUrl || session.gatewayUrl)) {
    sendJson(res, 409, { error: "already_bound", detail: "task is already bound; injection is too late" });
    return;
  }

  let updated = false;
  if (Object.prototype.hasOwnProperty.call(parsedBody, "skills")) {
    session.skills = normalizeInjectedSkills(parsedBody.skills);
    updated = true;
  }
  if (Object.prototype.hasOwnProperty.call(parsedBody, "mcp_config") || Object.prototype.hasOwnProperty.call(parsedBody, "mcp_servers")) {
    session.mcpConfig = normalizeMcpConfig(parsedBody.mcp_config ?? parsedBody.mcp_servers);
    updated = true;
  }

  if (!updated) {
    sendJson(res, 400, { error: "invalid request body", detail: "expected 'skills' and/or 'mcp_config'" });
    return;
  }

  const servers = getMcpServersFromConfig(session.mcpConfig);
  persist("task-inject", {
    taskId,
    request: requestRecord,
    result: { skills: session.skills.length, mcpServers: Object.keys(servers).length },
  });
  sendJson(res, 200, {
    ok: true,
    task_id: taskId,
    queued: true,
    skills: session.skills.length,
    mcp_servers: Object.keys(servers).length,
  });
}

function handleEvents(req, res, taskId, requestRecord, principal) {
  const session = sessions.get(taskId);
  if (!checkOwnership(res, session, taskId, principal)) return;
  if (!session) {
    // Auth disabled (principal=null) and session not found — preserve existing behaviour.
    console.log(`[shim] GET /events for UNKNOWN task ${taskId} — returning empty { events: [], total: 0 }`);
    persist("events-unknown", { taskId, request: requestRecord });
    sendJson(res, 200, { events: [], total: 0 });
    return;
  }

  // Parse ?since= from query string — CLI sends ISO timestamp, expects only newer events.
  const sinceStr = (req.url || "").includes("?")
    ? new URLSearchParams(req.url.split("?")[1]).get("since")
    : null;
  const sinceTs = sinceStr ? new Date(sinceStr).getTime() : null;

  // Safety net (Bug 1): ensure the pod poller is running for any bound session.
  // The poller is normally started once inside allocateViaSandboxClaim after a
  // successful bind, but starting it here as well guarantees pod events are
  // merged even if that post-bind start was missed (e.g. CLI reconnect, or the
  // bind/route was configured on a path that didn't reach startPodPoller).
  // startPodPoller is idempotent — it no-ops when a poller already exists.
  if (session.routeMode || session.podUrl || POD_BASE_URL) {
    startPodPoller(taskId);
  }

  const allEvents = session.events || [];

  // On reconnect: if we've already served events once (CLI reconnected) and there
  // are existing events, inject a session.resume marker into the buffer once so the
  // CLI sidebar can indicate the session was resumed rather than freshly started.
  if (session._firstPollDone && !session._resumeInjected && allEvents.length > 0) {
    session._resumeInjected = true;
    const resumeTime = nowIso();
    const resumeEvt = {
      id: `evt-resume-${uuidv4()}`,
      timestamp: resumeTime,
      parentId: allEvents.length > 0 ? (allEvents[allEvents.length - 1].id || null) : null,
      type: "session.resume",
      data: {
        resumeTime,
        eventCount: allEvents.length,
      },
    };
    pushEvent(session, resumeEvt);
    console.log(`[shim] injected session.resume event (eventCount=${resumeEvt.data.eventCount}) for task ${taskId}`);
  }

  // Filter by since if provided — only return events newer than the CLI's last seen timestamp.
  const events = sinceTs
    ? allEvents.filter(e => e.timestamp && new Date(e.timestamp).getTime() > sinceTs)
    : allEvents;

  if (!session._firstPollDone) {
    session._firstPollDone = true;
    console.log("\n" + "#".repeat(60));
    console.log(`[shim] >>> EVENTS FIRST HIT for task ${taskId} <<<`);
    console.log(`[shim] >>> serving ${events.length} events; events[0].type = ${events[0] && events[0].type}`);
    console.log(`[shim] >>> this is the session.start gate event the CLI waits for`);
    console.log("#".repeat(60) + "\n");
  } else {
    console.log(`[shim] GET /events for task ${taskId} — serving ${events.length} events (steady-state poll)`);
  }

  persist("events", { taskId, url: req.url, sinceStr, count: events.length, bufferSize: allEvents.length });
  sendJson(res, 200, { events, total: events.length });
}

function handleSteer(req, res, taskId, parsedBody, requestRecord, principal) {
  const body = parsedBody && typeof parsedBody === "object" ? parsedBody : {};
  const rawAttachments = normalizeAttachments(body.attachments);
  const attachments = filterSupportedImageAttachments(rawAttachments);
  const rejectedCount = rawAttachments.length - attachments.length;
  const attachmentSummary = summarizeAttachments(attachments);
  const content = body.content || body.message || "";
  if (rawAttachments.length > 0 && attachments.length === 0 && !content) {
    console.warn(`[shim] WARNING: rejected attachment-only steer; only inline raster images are allowed`);
    sendJson(res, 415, {
      error: "unsupported_media_type",
      detail: "only inline raster image attachments are accepted",
    });
    return;
  }
  const steerRecord = {
    type: body.type,
    content,
    external_id: body.external_id,
    attachmentSummary,
    receivedAt: nowIso(),
  };

  const session = sessions.get(taskId);
  if (!checkOwnership(res, session, taskId, principal)) return;
  if (session) {
    session.steers.push(steerRecord);
  }

  // Validate steer type — only warn, never reject (keeps CLI running).
  const VALID_STEER_TYPES = ["user_message", "abort", "mode_switch"];
  if (steerRecord.type !== undefined && !VALID_STEER_TYPES.includes(steerRecord.type)) {
    console.warn(`[shim] WARNING: unknown steer type "${steerRecord.type}" (expected: ${VALID_STEER_TYPES.join("|")})`);
  }

  console.log("\n" + "[shim] >>> STEER RECEIVED <<<");
  console.log(`[shim] >>> task: ${taskId}`);
  console.log(`[shim] >>> type: ${steerRecord.type}`);
  console.log(`[shim] >>> content: ${JSON.stringify(attachmentSummary ? (content || attachmentSummary) : content)}`);
  console.log(`[shim] >>> external_id: ${steerRecord.external_id}`);
  if (attachments.length > 0) {
    console.log(`[shim] >>> attachments: ${attachmentSummary || `${attachments.length} attachment(s)`}`);
  }
  if (rejectedCount > 0) {
    console.warn(`[shim] WARNING: dropped ${rejectedCount} non-image attachment(s); only inline raster images are allowed`);
  }
  if (!session) console.log(`[shim] >>> (warning: no in-memory session for this task)`);
  console.log("");

  // Push a user.message event immediately so the CLI poll sees the typed message
  // regardless of whether the sandbox bind succeeds or fails.
  //
  // SCHEMA CONTRACT (schemas/session-events.schema.json → UserMessageEvent /
  // UserMessageData, both additionalProperties:false):
  //   • The EVENT requires `parentId` (uuid|null) — link it into the event chain.
  //   • `data` permits ONLY known keys; `external_id` is NOT one of them, so it
  //     must NOT be sent (it was previously, violating the schema).
  //   • `data.source` is a TIMELINE-FILTER marker: any value (e.g. "skill-pdf",
  //     or the old "user") tells the CLI this message is injected and HIDES it
  //     from the user. A genuine user-typed message MUST omit `source` entirely
  //     — that is what makes the CLI render it as a user bubble.
  // `interactionId` (a permitted key) carries the steer correlation id.
  if (session && steerRecord.type === "user_message") {
    const shortId = uuidv4().replace(/-/g, "").slice(0, 12);
    const displayContent = content || attachmentSummary || "";
    const externalId = body.external_id || body.externalId || `shim-${shortId}`;
    const lastEvt = session.events[session.events.length - 1];
    pushEvent(session, {
      id: `evt-user-msg-${shortId}`,
      type: "user.message",
      timestamp: new Date().toISOString(),
      parentId: lastEvt && lastEvt.id ? lastEvt.id : null,
      data: {
        content: displayContent,
        interactionId: externalId,
      },
    });

    // Debug info event — visible in CLI as a status line (gated; OFF by default).
    if (SHIM_DEBUG_EVENTS) {
      const preview = content.length > 60 ? content.slice(0, 60) + "…" : content;
      const podTarget_ = session.routeMode === "router"
        ? `router→${session.sandboxId||"?"}`
        : (session.podUrl || "not-bound");
      pushEvent(session, {
        id: `evt-dbg-steer-${shortId}`,
        timestamp: new Date().toISOString(),
        parentId: null,
        type: "session.info",
        data: {
          message: `📨 Message received (${displayContent.length} chars) → forwarding to ${podTarget_}: "${preview || attachmentSummary}"`,
        },
      });
    }
  }

  // Pod mode: forward the steered message to the backend (fire-and-forget).
  const steerSession = sessions.get(taskId);
  if ((steerSession && (steerSession.podUrl || steerSession.routeMode === "router")) || POD_BASE_URL) {
    forwardSteerToPod(taskId, { ...steerRecord, attachments });
  }

  persist("steer", { taskId, steer: steerRecord, request: requestRecord });
  sendJson(res, 200, { ok: true });
}

// --------------------------------------------------------------------------
// RPC handler — POST /[agents/]tasks/{id}/rpc  (shim v0.6)
// Per protocol-spec §8a: POST returns {id: reqId} immediately; the result is
// stored and consumed by GET /tasks/{id}/rpc/{reqId}.
// --------------------------------------------------------------------------
function handleRpc(req, res, taskId, parsedBody, requestRecord, principal) {
  const _rpcSession = sessions.get(taskId);
  if (!checkOwnership(res, _rpcSession, taskId, principal)) return;
  let rpcMethod;
  let params;
  let reqId;
  try {
    const body = parsedBody && typeof parsedBody === "object" ? parsedBody : {};
    rpcMethod = body.rpc_method || body.method;
    params = body.params;
    // Use caller-supplied id if present, else generate one.
    reqId = (body.id !== undefined && body.id !== null) ? String(body.id) : uuidv4();

    let result;
    switch (rpcMethod) {
      case "session.workspaces.diff": {
        try {
          const { execSync } = require('child_process');
          const cwd = process.cwd();
          const rawDiff = execSync('git diff', { encoding: 'utf8', cwd }).trim();
          const statOutput = execSync('git diff --numstat', { encoding: 'utf8', cwd }).trim();

          const files = [];
          let totalAdd = 0, totalDel = 0;
          for (const line of statOutput.split('\n').filter(Boolean)) {
            const [add, del, file] = line.split('\t');
            const a = parseInt(add, 10) || 0;
            const d = parseInt(del, 10) || 0;
            totalAdd += a; totalDel += d;
            files.push({ path: file, additions: a, deletions: d });
          }

          console.log(`[shim] RPC session.workspaces.diff → ${files.length} files changed (reqId=${reqId})`);
          result = {
            diff: rawDiff,
            files,
            stats: { additions: totalAdd, deletions: totalDel, files: files.length },
          };
        } catch (err) {
          console.log(`[shim] workspaces.diff git error: ${err.message}`);
          result = { diff: '', files: [], stats: { additions: 0, deletions: 0, files: 0 } };
        }
        break;
      }

      case "session.model.list": {
        const FALLBACK_MODELS = [
          { id: "gpt-4o", name: "GPT-4o" },
          { id: "claude-sonnet-4.5", name: "Claude Sonnet 4.5" },
        ];

        // Register as pending immediately so the CLI can start polling.
        rpcResults.set(`${taskId}:${reqId}`, { state: "pending" });
        sendJson(res, 200, { id: reqId });

        (async () => {
          let list = FALLBACK_MODELS;

          // If a non-GitHub-Copilot LLM source is configured, return its model directly.
          if (llmConfig.source === "foundry" && llmConfig.foundry.model) {
            const m = llmConfig.foundry.model;
            list = [{ id: m, name: m }];
            const existing = taskModelInfo.get(taskId) || {};
            taskModelInfo.set(taskId, { ...existing, defaultModel: m, models: list });
            console.log(`[shim] RPC session.model.list → foundry model: ${m} (reqId=${reqId})`);
            rpcResults.set(`${taskId}:${reqId}`, { state: "completed", result: { list } });
            persist("rpc", { taskId, rpcMethod, params, reqId, result: { list } });
            return;
          }
          if (llmConfig.source === "aks-ai-manager" && llmConfig.aksAiManager.model) {
            const m = llmConfig.aksAiManager.model;
            list = [{ id: m, name: m }];
            const existing = taskModelInfo.get(taskId) || {};
            taskModelInfo.set(taskId, { ...existing, defaultModel: m, models: list });
            console.log(`[shim] RPC session.model.list → aks-ai-manager model: ${m} (reqId=${reqId})`);
            rpcResults.set(`${taskId}:${reqId}`, { state: "completed", result: { list } });
            persist("rpc", { taskId, rpcMethod, params, reqId, result: { list } });
            return;
          }

          // Use the caller's token stored on the task at creation time — the shim
          // container has no `gh` CLI, so we never shell out for it.
          const storedToken = (sessions.get(taskId) || {}).githubToken || null;

          if (storedToken) {
            try {
              // api.githubcopilot.com requires a minted Copilot token, NOT a raw
              // gho_ OAuth token. Under GITHUB_TOKEN_AUTH=1 the wire token is a
              // gho_ token (it has to pass GET api.github.com/user), so exchange
              // it first. If exchange fails the caller likely already handed us a
              // Copilot token (auth-disabled/k3s path) — use it directly.
              const minted = await mintCopilotToken(storedToken);
              const oauthToken = minted || storedToken;
              console.log(`[shim] RPC session.model.list → fetching from api.githubcopilot.com (reqId=${reqId}, tokenExchange=${minted ? "ok" : "skipped"})`);
              const rawModels = await new Promise((resolve, reject) => {
                const options = {
                  hostname: "api.githubcopilot.com",
                  path: "/models",
                  method: "GET",
                  headers: {
                    "Authorization": `Bearer ${oauthToken}`,
                    "Content-Type": "application/json",
                    "Copilot-Integration-Id": COPILOT_INTEGRATION_ID,
                    "Editor-Version": COPILOT_EDITOR_VERSION,
                  },
                };
                const hreq = https.request(options, (hres) => {
                  let raw = "";
                  hres.on("data", (chunk) => { raw += chunk; });
                  hres.on("end", () => {
                    try {
                      const parsed = JSON.parse(raw);
                      const models = parsed.data || parsed.models || [];
                      if (Array.isArray(models) && models.length > 0) {
                        resolve(models);
                      } else {
                        reject(new Error(`Empty or unexpected models response (status ${hres.statusCode})`));
                      }
                    } catch (parseErr) {
                      reject(parseErr);
                    }
                  });
                });
                hreq.on("error", reject);
                hreq.end();
              });
              console.log(`[shim] RPC session.model.list → raw model IDs from API: ${rawModels.map(m => m.id).join(", ")} (reqId=${reqId})`);
              // Keep only picker-enabled models and deduplicate by display name
              // (the API returns multiple version variants of the same model,
              // e.g. gpt-4o and gpt-4o-2024-08-06 both named "GPT-4o").
              const seenNames = new Set();
              const deduped = [];
              for (const item of rawModels) {
                if (!item || !item.id || !item.name) continue;
                if (item.model_picker_enabled === false) continue;
                if (seenNames.has(item.name)) continue;
                seenNames.add(item.name);
                deduped.push({ id: item.id, name: item.name });
              }
              const filtered = deduped.length > 0 ? deduped : rawModels
                .filter(m => m && m.id && m.name)
                .map(item => ({ id: item.id, name: item.name }));
              if (filtered.length > 0) {
                list = filtered;
                // Record the REAL models + API default so session.model.getCurrent
                // and session.get can report an actual model instead of a placeholder.
                const defaultModel = pickDefaultModel(rawModels);
                const existing = taskModelInfo.get(taskId) || {};
                taskModelInfo.set(taskId, { ...existing, defaultModel, models: filtered });
                console.log(`[shim] RPC session.model.list → got ${list.length} model(s) from API, default=${defaultModel} (reqId=${reqId})`);
              } else {
                console.log(`[shim] RPC session.model.list → no models from API, using fallback (reqId=${reqId})`);
              }
            } catch (fetchErr) {
              console.error(`[shim] session.model.list fetch failed, using fallback: ${fetchErr.message}`);
            }
          } else {
            console.log(`[shim] RPC session.model.list → no task token found, using fallback (reqId=${reqId})`);
          }
          const asyncResult = { list };
          rpcResults.set(`${taskId}:${reqId}`, { state: "completed", result: asyncResult });
          persist("rpc", { taskId, rpcMethod, params, reqId, result: asyncResult });
        })();

        return; // response already sent; skip bottom rpcResults.set / sendJson
      }

      case "session.model.setCurrent":
      case "session.model.switchTo": {
        const modelId = params?.modelId ?? params?.id ?? resolveCurrentModel(taskId);
        const reasoningEffort = params?.reasoningEffort ?? null;
        const prev = taskSelectedModel.get(taskId)?.modelId ?? resolveCurrentModel(taskId);
        taskSelectedModel.set(taskId, { modelId, reasoningEffort });
        console.log(`[shim] RPC ${rpcMethod} → stored modelId=${modelId} reasoningEffort=${reasoningEffort} for task ${taskId}`);
        // Push session.model_change event so the CLI UI indicator updates immediately.
        const session = sessions.get(taskId);
        if (session && modelId !== prev) {
          const modelChangeEvt = {
            id: uuidv4(),
            type: "session.model_change",
            timestamp: new Date().toISOString(),
            data: { newModel: modelId, ...(prev ? { previousModel: prev } : {}) },
          };
          pushEvent(session, modelChangeEvt);
          console.log(`[shim] pushed session.model_change event: ${prev ?? "none"} → ${modelId}`);
        }
        result = { modelId };
        break;
      }

      case "session.model.getCurrent": {
        const modelId = resolveCurrentModel(taskId);
        const reasoningEffort = taskSelectedModel.get(taskId)?.reasoningEffort ?? null;
        console.log(`[shim] RPC session.model.getCurrent → modelId=${modelId} (reqId=${reqId})`);
        result = { id: modelId, modelId, name: modelId, reasoningEffort };
        break;
      }

      case "session.permissions.getAllowAll":
        console.log(`[shim] RPC session.permissions.getAllowAll → allowAll=true (reqId=${reqId})`);
        result = { allowAll: true, allowedTools: [] };
        break;

      // ----- Tier 1: real implementations -----

      case "session.send": {
        const content = params?.content ?? params?.message ?? "";
        const externalId = params?.external_id ?? params?.externalId ?? "";
        const rawAttachments = normalizeAttachments(params?.attachments);
        const attachments = filterSupportedImageAttachments(rawAttachments);
        const rejectedCount = rawAttachments.length - attachments.length;
        const attachmentSummary = summarizeAttachments(attachments);
        const displayContent = content || attachmentSummary || "";
        if (rawAttachments.length > 0 && attachments.length === 0 && !content) {
          result = {
            error: "unsupported_media_type",
            detail: "only inline raster image attachments are accepted",
          };
          console.warn(`[shim] WARNING: rejected RPC session.send attachment-only payload; only inline raster images are allowed`);
          break;
        }
        const session = sessions.get(taskId);
        if (session) {
          const shortId = uuidv4().replace(/-/g, "").slice(0, 12);
          const lastEvt = session.events[session.events.length - 1];
          // Schema-correct user.message (see handleSteer): no `source` (so the
          // CLI renders it as a genuine user bubble), no illegal `external_id`,
          // and a `parentId` linking it into the event chain.
          pushEvent(session, {
            id: `evt-user-msg-${shortId}`,
            type: "user.message",
            timestamp: new Date().toISOString(),
            parentId: lastEvt && lastEvt.id ? lastEvt.id : null,
            data: { content: displayContent, interactionId: externalId },
          });
        }
        if (rejectedCount > 0) {
          console.warn(`[shim] WARNING: dropped ${rejectedCount} non-image attachment(s) from RPC session.send; only inline raster images are allowed`);
        }
        forwardSteerToPod(taskId, { type: "user_message", content, external_id: externalId, attachments });
        console.log(`[shim] RPC session.send → forwarded user_message (reqId=${reqId})`);
        result = { ok: true };
        break;
      }

      case "session.abort": {
        const session = sessions.get(taskId);
        if (session && (session.podUrl || session.routeMode === "router")) {
          forwardSteerToPod(taskId, { type: "abort" });
        }
        if (session) {
          pushEvent(session, {
            id: uuidv4(),
            type: "user.abort",
            timestamp: new Date().toISOString(),
            data: {},
          });
        }
        console.log(`[shim] RPC session.abort → aborted current turn (reqId=${reqId})`);
        result = { ok: true };
        break;
      }

      case "session.mode.get": {
        const session = sessions.get(taskId);
        const mode = (session && session.mode) || "chat";
        console.log(`[shim] RPC session.mode.get → mode=${mode} (reqId=${reqId})`);
        result = { mode };
        break;
      }

      case "session.mode.set": {
        const session = sessions.get(taskId);
        const mode = params?.mode ?? "chat";
        if (session) {
          session.mode = mode;
          pushEvent(session, {
            id: uuidv4(),
            type: "session.mode_changed",
            timestamp: new Date().toISOString(),
            data: { mode },
          });
        }
        console.log(`[shim] RPC session.mode.set → mode=${mode} (reqId=${reqId})`);
        result = { ok: true };
        break;
      }

      case "session.permissions.setAllowAll": {
        const session = sessions.get(taskId);
        const allow = params?.allow ?? params?.allowAll ?? true;
        if (session) {
          session.allowAllPermissions = allow;
          pushEvent(session, {
            id: uuidv4(),
            type: "session.permissions_changed",
            timestamp: new Date().toISOString(),
            data: { allowAll: allow },
          });
        }
        console.log(`[shim] RPC session.permissions.setAllowAll → allow=${allow} (reqId=${reqId})`);
        result = { ok: true };
        break;
      }

      case "session.permissions.handlePendingPermissionRequest": {
        const session = sessions.get(taskId);
        const target = podTarget(session, "/rpc");
        if (target) {
          fetch(target.url, {
            method: "POST",
            headers: { "Content-Type": "application/json", ...target.headers },
            body: JSON.stringify({ rpc_method: rpcMethod, method: rpcMethod, params }),
          }).catch((err) => console.error(`[shim] handlePendingPermissionRequest forward error: ${err.message}`));
          console.log(`[shim] RPC ${rpcMethod} → forwarded to pod (reqId=${reqId})`);
        } else {
          console.log(`[shim] RPC ${rpcMethod} → no pod bound, ack only (reqId=${reqId})`);
        }
        result = { ok: true };
        break;
      }

      case "session.shutdown":
      case "session.destroy": {
        const session = sessions.get(taskId);
        if (session) {
          session.terminated = true;
          pushEvent(session, {
            id: uuidv4(),
            type: "session.deleted",
            timestamp: new Date().toISOString(),
            data: { id: taskId },
          });
        }
        console.log(`[shim] RPC ${rpcMethod} → session terminated (reqId=${reqId})`);
        result = { ok: true };
        break;
      }

      case "session.list": {
        const list = [];
        for (const [id, s] of sessions) {
          list.push({ id, status: s.terminated ? "terminated" : "active" });
        }
        console.log(`[shim] RPC session.list → ${list.length} session(s) (reqId=${reqId})`);
        result = { sessions: list };
        break;
      }

      case "session.get":
      case "session.getAll":
      case "session.getCurrent": {
        const session = sessions.get(taskId);
        const stored = resolveCurrentModel(taskId);
        result = {
          id: taskId,
          status: session && session.terminated ? "terminated" : "active",
          model: stored,
          mode: (session && session.mode) || "chat",
        };
        console.log(`[shim] RPC ${rpcMethod} → session info model=${stored} (reqId=${reqId})`);
        break;
      }

      // ----- Tier 2: reasonable stubs -----

      case "session.create":
        console.log(`[shim] RPC ${rpcMethod} — stub (reqId=${reqId})`);
        result = { id: taskId, ok: true };
        break;

      case "session.mcp.list":
        console.log(`[shim] RPC ${rpcMethod} → listing MCP servers (reqId=${reqId})`);
        result = { servers: listSessionMcpServers(sessions.get(taskId)) };
        break;

      case "session.skills.list":
        console.log(`[shim] RPC ${rpcMethod} → listing skills (reqId=${reqId})`);
        result = { skills: listSessionSkills(sessions.get(taskId)) };
        break;

      case "session.workspaces.list":
        console.log(`[shim] RPC ${rpcMethod} — stub (reqId=${reqId})`);
        result = { workspaces: [] };
        break;

      case "session.event":
        console.log(`[shim] RPC ${rpcMethod} — stub (reqId=${reqId}) event=${JSON.stringify(params)}`);
        result = { ok: true };
        break;

      case "session.delete":
      case "session.resume":
      case "session.setForeground":
      case "session.foreground":
      case "session.background":
      case "session.lifecycle":
      case "session.import_legacy":
      case "session.history.compact":
      case "session.snapshot_rewind":
      case "session.handoff":
      case "session.ui.handlePendingTextRequest":
      case "session.ui.handlePendingConfirmationRequest":
        console.log(`[shim] RPC ${rpcMethod} — stub (reqId=${reqId})`);
        result = { ok: true };
        break;

      default:
        // Prefix-matched namespaces — keep the CLI happy without a per-method case.
        if (
          rpcMethod &&
          (rpcMethod.startsWith("session.agent.") ||
            rpcMethod.startsWith("session.canvas.") ||
            rpcMethod.startsWith("session.extensions."))
        ) {
          console.log(`[shim] RPC ${rpcMethod} — stub (reqId=${reqId})`);
          result = { ok: true };
          break;
        }
        // Unknown method — log at WARN level so we discover new RPCs, but keep
        // the CLI running (never error). Return a stub ack.
        console.warn(`[shim] >>> UNKNOWN RPC: ${rpcMethod} — returning stub ack (reqId=${reqId}) params=${JSON.stringify(params)} <<<`);
        result = { ok: true, _stub: true };
        break;
    }

    // Store the result so GET /rpc/{reqId} can return it.
    rpcResults.set(`${taskId}:${reqId}`, { state: "completed", result });

    persist("rpc", { taskId, rpcMethod, params, reqId, result });
    // Return only {id} — the CLI polls GET /rpc/{reqId} for the actual result.
    sendJson(res, 200, { id: reqId });
  } catch (err) {
    console.error(`[shim] RPC handler error: ${err.stack || err.message}`);
    persist("rpc-error", {
      taskId,
      rpcMethod,
      params,
      error: String(err && (err.stack || err.message)),
      request: requestRecord,
    });
    try {
      if (!res.headersSent) {
        sendJson(res, 200, { id: reqId ?? uuidv4() });
      } else {
        res.end();
      }
    } catch (_e) {
      /* ignore */
    }
  }
}

// GET /[agents/]tasks/{id}/rpc/{reqId}  (shim v0.6)
// Returns { state: "completed", result, id: reqId } once the result is stored.
// Returns { state: "pending", id: reqId } if somehow polled before POST stores it.
function handleGetRpcResult(req, res, taskId, reqId, requestRecord, principal) {
  const session = sessions.get(taskId);
  if (!checkOwnership(res, session, taskId, principal)) return;
  const key = `${taskId}:${reqId}`;
  const stored = rpcResults.get(key);
  if (stored) {
    console.log(`[shim] GET /rpc/${reqId} → state=${stored.state}`);
    persist("rpc-poll", { taskId, reqId, state: stored.state });
    sendJson(res, 200, { id: reqId, state: stored.state, result: stored.result });
  } else {
    console.log(`[shim] GET /rpc/${reqId} → pending (not yet stored)`);
    sendJson(res, 200, { id: reqId, state: "pending" });
  }
}

function handleCatchAll(req, res, parsedBody, rawBody, requestRecord) {
  console.log(`[shim] CATCH-ALL ${req.method} ${req.url} (this is post-allocation traffic — inspect it!)`);
  persist("catchall", { request: requestRecord });

  if (req.method === "GET" || req.method === "HEAD") {
    sendJson(res, 200, { status: "ok" });
    return;
  }
  // Return 200 (not 501) for unrecognised POSTs too — the CLI keeps running and
  // 200s won't cause issues as we discover more endpoints.
  sendJson(res, 200, { status: "ok", path: (req.url || "").split("?")[0] });
}

// ==========================================================================
// Admin API + UI  (shim v1.3)
// --------------------------------------------------------------------------
// All /admin/* API routes are gated by ADMIN_TOKEN (separate from the GitHub
// identity auth on /agents/*). The token may be supplied either as
// `Authorization: Bearer <ADMIN_TOKEN>` or as a `?token=<ADMIN_TOKEN>` query
// param (the latter lets the static UI page authenticate XHRs easily). The UI
// HTML page (GET /admin, /admin/, /admin/ui) is served WITHOUT a token check so
// the browser can load it and prompt the operator for the token.
// ==========================================================================

// Pull the admin token from the Authorization header or a ?token= query param.
function extractAdminToken(req) {
  const bearer = extractBearer(req);
  if (bearer) return bearer;
  try {
    const u = new URL(req.url, "http://localhost");
    const q = u.searchParams.get("token");
    if (q) return q.trim();
  } catch (_) { /* ignore */ }
  return null;
}

// Gate an /admin/* API request. Returns true if authorized; otherwise writes a
// 401 and returns false. Accepts either an Entra ID JWT or the ADMIN_TOKEN.
async function requireAdminAuth(req, res) {
  const tok = extractAdminToken(req);
  if (!tok) {
    sendJson(res, 401, { error: "admin_unauthorized" });
    return false;
  }
  // Entra ID JWT path (header starts with "eyJ").
  if (tok.startsWith("eyJ")) {
    const claims = await validateEntraJwt(tok);
    if (claims) {
      console.log(`[shim] admin auth OK via Entra (upn=${claims.preferred_username || claims.upn || claims.email || "?"})`);
      return true;
    }
    sendJson(res, 401, { error: "admin_unauthorized", detail: "Invalid or expired Entra token" });
    return false;
  }
  // ADMIN_TOKEN static fallback (kubectl / CI use).
  if (ADMIN_TOKEN && tok === ADMIN_TOKEN) return true;
  sendJson(res, 401, { error: "admin_unauthorized" });
  return false;
}

// Build the redaction-safe admin view of a single session (NEVER exposes
// githubToken or any raw credential).
function adminSessionView(s) {
  return {
    taskId: s.taskId,
    createdAt: s.createdAt || null,
    owner: { login: s.ownerLogin || null, id: s.owner != null ? s.owner : null },
    model: resolveCurrentModel(s.taskId),
    mode: s.mode || "chat",
    status: s.terminated ? "terminated" : "active",
    routeMode: s.routeMode || null,
    sandboxId: s.sandboxId || null,
    steerCount: Array.isArray(s.steers) ? s.steers.length : 0,
    eventCount: Array.isArray(s.events) ? s.events.length : 0,
  };
}

// GET /admin/sessions — list all in-memory sessions (tokens redacted).
function handleAdminSessions(req, res) {
  const list = [];
  for (const s of sessions.values()) list.push(adminSessionView(s));
  sendJson(res, 200, { sessions: list });
}

// GET /admin/sessions/:taskId — single session detail (tokens redacted).
function handleAdminGetSession(req, res, taskId) {
  const s = sessions.get(taskId);
  if (!s) {
    sendJson(res, 404, { error: "not_found", detail: `session ${taskId} not found` });
    return;
  }
  sendJson(res, 200, adminSessionView(s));
}

// GET /admin/sessions/:taskId/events — full event log for a session (tokens redacted).
// Query params: ?limit=N (default 200), ?since=<ISO> (only events after this timestamp).
function handleAdminSessionEvents(req, res, taskId) {
  const s = sessions.get(taskId);
  if (!s) {
    sendJson(res, 404, { error: "not_found", detail: `session ${taskId} not found` });
    return;
  }
  const qs = (req.url || "").includes("?") ? new URLSearchParams(req.url.split("?")[1]) : null;
  const limitParam = qs ? parseInt(qs.get("limit") || "200", 10) : 200;
  const limit = isNaN(limitParam) || limitParam < 1 ? 200 : Math.min(limitParam, 2000);
  const sinceStr = qs ? qs.get("since") : null;
  const sinceMs = sinceStr ? new Date(sinceStr).getTime() : null;

  let events = Array.isArray(s.events) ? s.events : [];
  if (sinceMs && !isNaN(sinceMs)) {
    events = events.filter((e) => e && e.timestamp && new Date(e.timestamp).getTime() > sinceMs);
  }
  const total = events.length;
  events = events.slice(-limit);
  sendJson(res, 200, { taskId, events, total, truncated: total > limit });
}

// DELETE /admin/sessions/:taskId — mark a session terminated + emit a
// session.deleted event. Does NOT call kubectl; if a SandboxClaim is bound it
// only logs that the claim should be reaped (cleanup remains the TTL sweep /
// session-lifecycle path's responsibility).
function handleAdminDeleteSession(req, res, taskId) {
  const s = sessions.get(taskId);
  if (!s) {
    sendJson(res, 404, { error: "not_found", detail: `session ${taskId} not found` });
    return;
  }
  s.terminated = true;
  const evt = {
    id: `evt-admin-del-${taskId.slice(0, 8)}-${Date.now()}`,
    timestamp: nowIso(),
    parentId: null,
    type: "session.deleted",
    data: { reason: "admin_terminated" },
  };
  if (Array.isArray(s.events)) pushEvent(s, evt);
  if (s.sandboxId) {
    console.log(`[shim:admin] session ${taskId} terminated — SandboxClaim ` +
      `${s.claimName || s.sandboxId} (sandboxId=${s.sandboxId}) should be deleted by the lifecycle sweep`);
  }
  console.log(`[shim:admin] DELETE /admin/sessions/${taskId} → terminated`);
  persist("admin-session-delete", { taskId, sandboxId: s.sandboxId || null });
  sendJson(res, 200, { ok: true });
}

// In-memory metadata for allowlist entries: id → { login, avatarUrl, addedAt }
const allowlistMeta = new Map();

// GET /admin/allowlist — current runtime allowlist + whether auth is enabled.
function handleAdminGetAllowlist(req, res) {
  const entries = Array.from(GITHUB_ALLOWED_USER_IDS).map((id) => {
    const m = allowlistMeta.get(id) || {};
    return { id, login: m.login || null, avatarUrl: m.avatarUrl || null, addedAt: m.addedAt || null };
  });
  sendJson(res, 200, {
    allowedIds: Array.from(GITHUB_ALLOWED_USER_IDS),
    entries,
    authEnabled: GITHUB_TOKEN_AUTH,
  });
}

// POST /admin/allowlist — replace the runtime allowlist set in place.
// Accepts { allowedIds, entries: [{ id, login, avatarUrl }] }
// RUNTIME ONLY: this mutates in-memory state; not persisted across pod restarts.
function handleAdminSetAllowlist(req, res, parsedBody) {
  const raw = parsedBody && Array.isArray(parsedBody.allowedIds) ? parsedBody.allowedIds : null;
  if (!raw) {
    sendJson(res, 400, { error: "invalid_body", detail: "expected { allowedIds: [ ...numeric id strings ] }" });
    return;
  }
  const ids = raw.map((x) => String(x).trim()).filter(Boolean);
  GITHUB_ALLOWED_USER_IDS.clear();
  // Remove stale metadata entries
  for (const k of allowlistMeta.keys()) {
    if (!ids.includes(k)) allowlistMeta.delete(k);
  }
  for (const id of ids) {
    GITHUB_ALLOWED_USER_IDS.add(id);
  }
  // Merge optional metadata
  const metaArray = Array.isArray(parsedBody.entries) ? parsedBody.entries : [];
  for (const e of metaArray) {
    if (!e || !e.id) continue;
    const sid = String(e.id).trim();
    if (!GITHUB_ALLOWED_USER_IDS.has(sid)) continue;
    allowlistMeta.set(sid, {
      login:     e.login     || allowlistMeta.get(sid)?.login     || null,
      avatarUrl: e.avatarUrl || allowlistMeta.get(sid)?.avatarUrl || null,
      addedAt:   allowlistMeta.get(sid)?.addedAt || new Date().toISOString(),
    });
  }
  // Set addedAt for new entries with no metadata
  for (const id of ids) {
    if (!allowlistMeta.has(id)) {
      allowlistMeta.set(id, { login: null, avatarUrl: null, addedAt: new Date().toISOString() });
    }
  }
  console.log(`[shim:admin] POST /admin/allowlist → [${ids.join(", ")}]`);
  const entries = ids.map((id) => ({ id, ...allowlistMeta.get(id) }));
  sendJson(res, 200, { ok: true, allowedIds: ids, entries });
}

// GET /admin/llm-config — current LLM source configuration (API keys masked).
function handleAdminGetLlmConfig(req, res) {
  function mask(s) { return s ? "***" : ""; }
  sendJson(res, 200, {
    source: llmConfig.source,
    foundry: {
      type:            llmConfig.foundry.type,
      baseUrl:         llmConfig.foundry.baseUrl,
      model:           llmConfig.foundry.model,
      apiKeySet:       !!llmConfig.foundry.apiKey,
      bearerTokenSet:  !!llmConfig.foundry.bearerToken,
      wireApi:         llmConfig.foundry.wireApi,
      azureApiVersion: llmConfig.foundry.azureApiVersion,
    },
    aksAiManager: {
      subscriptionId:  llmConfig.aksAiManager.subscriptionId,
      resourceGroup:   llmConfig.aksAiManager.resourceGroup,
      aiManagerName:   llmConfig.aksAiManager.aiManagerName,
      namespaceName:   llmConfig.aksAiManager.namespaceName,
      endpoint:        llmConfig.aksAiManager.endpoint,
      apiKeySet:       !!llmConfig.aksAiManager.apiKey,
      model:           llmConfig.aksAiManager.model,
    },
  });
}

// POST /admin/llm-config — update the runtime LLM source config.
// Accepts the same shape as GET response, plus apiKey/bearerToken (write-only).
function handleAdminSetLlmConfig(req, res, body) {
  if (!body || !body.source) {
    sendJson(res, 400, { error: "invalid_body", detail: "expected { source, foundry?, aksAiManager? }" });
    return;
  }
  const valid = ["github-copilot", "foundry", "aks-ai-manager"];
  if (!valid.includes(body.source)) {
    sendJson(res, 400, { error: "invalid_source", detail: `source must be one of: ${valid.join(", ")}` });
    return;
  }
  llmConfig.source = body.source;
  if (body.foundry) {
    const f = body.foundry;
    if (f.type            !== undefined) llmConfig.foundry.type            = f.type;
    if (f.baseUrl         !== undefined) llmConfig.foundry.baseUrl         = f.baseUrl;
    if (f.model           !== undefined) llmConfig.foundry.model           = f.model;
    if (f.apiKey          !== undefined) llmConfig.foundry.apiKey          = f.apiKey;
    if (f.bearerToken     !== undefined) llmConfig.foundry.bearerToken     = f.bearerToken;
    if (f.wireApi         !== undefined) llmConfig.foundry.wireApi         = f.wireApi;
    if (f.azureApiVersion !== undefined) llmConfig.foundry.azureApiVersion = f.azureApiVersion;
  }
  if (body.aksAiManager) {
    const a = body.aksAiManager;
    if (a.subscriptionId !== undefined) llmConfig.aksAiManager.subscriptionId = a.subscriptionId;
    if (a.resourceGroup  !== undefined) llmConfig.aksAiManager.resourceGroup  = a.resourceGroup;
    if (a.aiManagerName  !== undefined) llmConfig.aksAiManager.aiManagerName  = a.aiManagerName;
    if (a.namespaceName  !== undefined) llmConfig.aksAiManager.namespaceName  = a.namespaceName;
    if (a.endpoint       !== undefined) llmConfig.aksAiManager.endpoint       = a.endpoint;
    if (a.apiKey         !== undefined) llmConfig.aksAiManager.apiKey         = a.apiKey;
    if (a.model          !== undefined) llmConfig.aksAiManager.model          = a.model;
  }
  console.log(`[shim:admin] POST /admin/llm-config → source=${llmConfig.source}`);
  handleAdminGetLlmConfig(req, res);
}

// GET /admin/pool — session counts + live warm pod list from k8s.
async function handleAdminPool(req, res) {
  let active = 0;
  let terminated = 0;
  for (const s of sessions.values()) {
    if (s.terminated) terminated++; else active++;
  }

  const ns = POD_NAMESPACE;
  const extBase = `/apis/${SANDBOX_API_GROUP}/${SANDBOX_API_VERSION}/namespaces/${ns}`;
  const coreBase = `/apis/agents.x-k8s.io/v1alpha1/namespaces/${ns}`;

  const [poolsR, sandboxesR] = await Promise.allSettled([
    k8sRequest("GET", `${extBase}/sandboxwarmpools`, null),
    k8sRequest("GET", `${coreBase}/sandboxes`, null),
  ]);

  const poolItems    = (poolsR.status    === "fulfilled" && poolsR.value.items)    || [];
  const sbxItems     = (sandboxesR.status === "fulfilled" && sandboxesR.value.items) || [];

  const namedPool    = poolItems.find(p => p.metadata && p.metadata.name === WARMPOOL) || poolItems[0] || null;
  const poolDesired  = (namedPool && namedPool.spec && namedPool.spec.replicas) || 0;
  const poolReady    = (namedPool && namedPool.status &&
    (namedPool.status.readyReplicas !== undefined ? namedPool.status.readyReplicas : namedPool.status.availableReplicas)) || 0;

  function podAge(obj) {
    const ts = obj && obj.metadata && obj.metadata.creationTimestamp;
    if (!ts) return "—";
    const sec = Math.floor((Date.now() - new Date(ts).getTime()) / 1000);
    if (sec < 60)   return sec + "s";
    if (sec < 3600) return Math.floor(sec / 60) + "m";
    if (sec < 86400) return Math.floor(sec / 3600) + "h";
    return Math.floor(sec / 86400) + "d";
  }

  const warmPods = sbxItems.map(s => {
    const phase  = (s.status && s.status.phase) || "Unknown";
    const image  = s.spec && s.spec.template && s.spec.template.spec &&
                   s.spec.template.spec.containers &&
                   s.spec.template.spec.containers[0] &&
                   s.spec.template.spec.containers[0].image || "—";
    return {
      name:   (s.metadata && s.metadata.name) || "—",
      status: phase,
      image:  image,
      age:    podAge(s),
    };
  });

  sendJson(res, 200, {
    active,
    terminated,
    total: sessions.size,
    warmPool: { ready: poolReady, desired: poolDesired },
    warmPods,
  });
}

// GET /admin/audit — newest-first slice of the auth audit ring buffer.
function handleAdminAudit(req, res) {
  sendJson(res, 200, { events: authAudit.slice().reverse() });
}

// Single self-contained admin UI page — dark, monospace, zero external deps.
const ADMIN_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>copilot-shim admin</title>
<script type="module" src="https://unpkg.com/@fluentui/web-components@2.6.1/dist/web-components.min.js"></script>
<script type="module">
  // Azure (Fluent 2) theme setup — pattern from portal-prototyper fluent-setup.js.
  import {
    accentBaseColor, baseLayerLuminance, bodyFont, typeRampBaseFontSize,
    typeRampBaseLineHeight, cornerRadius, neutralBaseColor, strokeWidth, SwatchRGB
  } from "https://unpkg.com/@fluentui/web-components@2.6.1";
  accentBaseColor.setValueFor(document.body, SwatchRGB.create(0, 120 / 255, 212 / 255));
  baseLayerLuminance.setValueFor(document.body, 1.0);
  bodyFont.setValueFor(document.body, "'Segoe UI', -apple-system, BlinkMacSystemFont, system-ui, sans-serif");
  typeRampBaseFontSize.setValueFor(document.body, '14px');
  typeRampBaseLineHeight.setValueFor(document.body, '20px');
  cornerRadius.setValueFor(document.body, 2);
  neutralBaseColor.setValueFor(document.body, SwatchRGB.create(250 / 255, 250 / 255, 250 / 255));
  strokeWidth.setValueFor(document.body, 1);
</script>
<style>
  :root {
    --bg:#fafafa; --card:#ffffff; --border:#d1d1d1; --fg:#242424; --fg2:#424242;
    --brand:#0078d4; --topbar:#1b1a19;
    --ok-bg:#f1faf1; --ok-fg:#107c10;
    --bad-bg:#fdf3f4; --bad-fg:#c50f1f;
    --warn-bg:#fff9f5; --warn-fg:#bc4b09;
    --info-bg:#f0f6fa; --info-fg:#004e8c;
  }
  * { box-sizing:border-box; }
  body {
    margin:0; background:var(--bg); color:var(--fg);
    font-family:"Segoe UI", -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
    font-size:14px; line-height:20px;
  }
  #topbar {
    background:var(--topbar); color:#fff; height:48px; display:flex;
    align-items:center; gap:16px; padding:0 16px;
  }
  #topbar h1 { font-size:15px; font-weight:600; margin:0; letter-spacing:.01em; }
  #topbar .status { font-size:13px; color:#c8c6c4; }
  .spacer { flex:1; }
  main { padding:20px; max-width:1100px; }
  h2 { font-size:16px; font-weight:600; margin:0 0 12px; }
  table { width:100%; border-collapse:collapse; background:var(--card); border:1px solid var(--border); border-radius:2px; overflow:hidden; }
  th, td { text-align:left; padding:8px 12px; border-bottom:1px solid var(--border); white-space:nowrap; }
  th { color:var(--fg2); font-weight:600; font-size:12px; background:#f5f5f5; }
  tr:last-child td { border-bottom:none; }
  td.mono, .mono { font-family:Consolas, "Courier New", Courier, monospace; font-size:13px; }
  .muted { color:#717171; }
  .empty { color:#717171; padding:16px; }
  .row { display:flex; gap:8px; align-items:center; margin-bottom:14px; flex-wrap:wrap; }
  .note { color:var(--fg2); font-size:13px; margin:8px 0; }
  .banner {
    background:var(--info-bg); color:var(--info-fg); border:1px solid #b4d6fa;
    padding:10px 14px; border-radius:2px; margin-bottom:14px; font-size:13px;
  }
  .codeblock {
    background:#1b1a19; color:#e8e8e8; font-family:Consolas, "Courier New", Courier, monospace;
    font-size:13px; padding:10px 12px; border-radius:2px; display:flex; align-items:center;
    justify-content:space-between; gap:12px; margin-bottom:12px;
  }
  .codeblock code { white-space:pre-wrap; word-break:break-all; }
  .cs-card { background:#ffffff; border:1px solid #d1d1d1; border-radius:4px; padding:16px; margin-bottom:12px; }
  .cs-head { display:flex; align-items:center; gap:10px; margin-bottom:8px; }
  .cs-num {
    flex:none; width:24px; height:24px; border-radius:50%; background:#0078d4; color:#fff;
    font-weight:600; font-size:13px; display:inline-flex; align-items:center; justify-content:center;
  }
  .cs-prompt {
    font-family:Consolas, "Courier New", Courier, monospace; font-weight:700; color:#0078d4;
    background:#f0f6fa; border:1px solid #b4d6fa; border-radius:2px; padding:1px 7px; font-size:14px;
  }
  .cs-title { font-size:15px; font-weight:600; }
  .cs-body { color:var(--fg2); font-size:13px; margin-bottom:12px; }
  .cs-label { color:var(--fg2); font-size:13px; font-weight:600; margin-bottom:6px; }
  .cs-actions { display:flex; gap:10px; flex-wrap:wrap; margin-bottom:10px; }
  .cs-actions #cs-launch::part(control) { min-height:40px; font-size:14px; padding:0 18px; }
  .cs-muted { color:#717171; font-size:12px; margin-top:4px; }
  .kpis { display:flex; gap:16px; flex-wrap:wrap; }
  .kpi { padding:18px 22px; min-width:150px; }
  .kpi .n { font-size:30px; font-weight:700; color:var(--brand); }
  .kpi .l { color:var(--fg2); font-size:13px; margin-top:4px; }
  .scroll { max-height:64vh; overflow:auto; border:1px solid var(--border); border-radius:2px; }
  #gate { position:fixed; inset:0; display:flex; align-items:center; justify-content:center; background:var(--bg); z-index:50; }
  #gate .gatecard { padding:28px 32px; min-width:340px; }
  #gate h2 { margin:0 0 6px; }
  #gate p { color:var(--fg2); font-size:13px; margin:0 0 16px; }
  #gate .err { color:var(--bad-fg); font-size:13px; margin-top:10px; min-height:16px; }
  fluent-card { background:var(--card); }
  fluent-badge { margin-left:0; }
  .app-hidden { display:none; }
</style>
</head>
<body>

<div id="gate">
  <fluent-card class="gatecard">
    <h2>copilot-shim admin</h2>
    <p>Enter the ADMIN_TOKEN to sign in.</p>
    <fluent-text-field type="password" id="gate-token" placeholder="ADMIN_TOKEN" style="width:100%"></fluent-text-field>
    <div style="margin-top:16px">
      <fluent-button appearance="primary" id="gate-signin">Sign in</fluent-button>
    </div>
    <div class="err" id="gate-err"></div>
  </fluent-card>
</div>

<div id="app" class="app-hidden">
  <div id="topbar">
    <h1>GitHub Copilot Kubernetes Sandbox Manager</h1>
    <span class="status" id="status">connecting...</span>
    <span class="spacer"></span>
    <span class="status">auto-refresh 5s</span>
    <fluent-button appearance="primary" id="btn-refresh">Refresh</fluent-button>
    <fluent-button appearance="neutral" id="btn-logout">Change token</fluent-button>
  </div>

  <fluent-tabs id="tabs" activeid="tab-sessions">
    <fluent-tab id="tab-sessions">Sessions</fluent-tab>
    <fluent-tab id="tab-allowlist">Allowlist</fluent-tab>
    <fluent-tab id="tab-audit">Audit Log</fluent-tab>
    <fluent-tab id="tab-pool">Pool</fluent-tab>
    <fluent-tab id="tab-connect">Connect</fluent-tab>
    <fluent-tab-panel id="panel-sessions"><main><div id="view-sessions"></div></main></fluent-tab-panel>
    <fluent-tab-panel id="panel-allowlist"><main><div id="view-allowlist"></div></main></fluent-tab-panel>
    <fluent-tab-panel id="panel-audit"><main><div id="view-audit"></div></main></fluent-tab-panel>
    <fluent-tab-panel id="panel-pool"><main><div id="view-pool"></div></main></fluent-tab-panel>
    <fluent-tab-panel id="panel-connect"><main><div id="view-connect"></div></main></fluent-tab-panel>
  </fluent-tabs>
</div>

<script>
(function(){
  var TOKEN = sessionStorage.getItem("shim_admin_token") || "";
  var activeTab = "sessions";
  var timer = null;

  function el(id){ return document.getElementById(id); }
  function esc(s){
    s = String(s == null ? "" : s);
    return s.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
  }
  function trunc(s){ s = String(s == null ? "" : s); return s.length > 12 ? s.slice(0,8) + "..." : s; }

  function setStatus(msg, bad){
    var s = el("status");
    if(!s) return;
    s.textContent = msg;
    s.style.color = bad ? "#f1707b" : "#c8c6c4";
  }

  function showGate(msg){
    el("app").classList.add("app-hidden");
    el("gate").style.display = "flex";
    el("gate-err").textContent = msg || "";
    var t = el("gate-token");
    if(t){ t.value = ""; setTimeout(function(){ try { t.focus(); } catch(e){} }, 50); }
  }
  function showApp(){
    el("gate").style.display = "none";
    el("app").classList.remove("app-hidden");
  }

  function api(path, opts){
    opts = opts || {};
    opts.headers = opts.headers || {};
    opts.headers["Authorization"] = "Bearer " + TOKEN;
    return fetch(path, opts).then(function(r){
      if(r.status === 401){
        sessionStorage.removeItem("shim_admin_token");
        TOKEN = "";
        if(timer){ clearInterval(timer); timer = null; }
        showGate("Unauthorized - check the token and try again.");
        throw new Error("unauthorized");
      }
      return r.json();
    });
  }

  function badge(text, kind){
    var map = {
      active:       ["var(--ok-bg)",  "var(--ok-fg)",  "#9fd89f"],
      terminated:   ["#f5f5f5",       "var(--fg2)",    "#d1d1d1"],
      auth_ok:      ["var(--ok-bg)",  "var(--ok-fg)",  "#9fd89f"],
      auth_denied:  ["var(--warn-bg)","var(--warn-fg)","#fdcfb4"],
      auth_blocked: ["var(--bad-bg)", "var(--bad-fg)", "#eeacb2"]
    };
    var c = map[kind] || ["var(--info-bg)", "var(--info-fg)", "#b4d6fa"];
    return '<fluent-badge appearance="filled" style="background:' + c[0] + ';color:' + c[1] +
      ';border:1px solid ' + c[2] + ';border-radius:2px;padding:2px 8px;font-weight:600">' + esc(text) + '</fluent-badge>';
  }

  function renderSessions(d){
    var rows = d.sessions || [];
    var v = el("view-sessions");
    if(!rows.length){ v.innerHTML = '<div class="empty">No sessions.</div>'; return; }
    var h = '<h2>Sessions</h2><table><thead><tr>' +
      '<th>Task ID</th><th>User</th><th>Model</th><th>Mode</th><th>Status</th>' +
      '<th>Steers</th><th>Events</th><th>Actions</th></tr></thead><tbody>';
    rows.forEach(function(s){
      var user = (s.owner && (s.owner.login || s.owner.id)) ? esc(s.owner.login || s.owner.id) : '<span class="muted">-</span>';
      var act = s.status === "terminated"
        ? '<span class="muted">-</span>'
        : '<fluent-button appearance="outline" data-kill="' + esc(s.taskId) +
          '" style="--accent-fill-rest:#c50f1f;--foreground-on-accent-rest:#fff">Kill</fluent-button>';
      h += '<tr>' +
        '<td class="mono" title="' + esc(s.taskId) + '">' + esc(trunc(s.taskId)) + '</td>' +
        '<td>' + user + '</td>' +
        '<td class="mono">' + esc(s.model || "-") + '</td>' +
        '<td>' + esc(s.mode || "-") + '</td>' +
        '<td>' + badge(s.status, s.status) + '</td>' +
        '<td>' + esc(s.steerCount) + '</td>' +
        '<td>' + esc(s.eventCount) + '</td>' +
        '<td>' + act + '</td>' +
        '</tr>';
    });
    h += '</tbody></table>';
    v.innerHTML = h;
    Array.prototype.forEach.call(v.querySelectorAll("[data-kill]"), function(b){
      b.addEventListener("click", function(){
        var id = b.getAttribute("data-kill");
        if(!window.confirm("Kill session " + id + "?")) return;
        api("/admin/sessions/" + encodeURIComponent(id), { method:"DELETE" }).then(function(){ refresh(); });
      });
    });
  }

  function renderAllowlist(d){
    var ids = d.allowedIds || [];
    var v = el("view-allowlist");
    var h = '<h2>Allowlist</h2>';
    h += '<div class="note">auth <b>' + (d.authEnabled ? "enabled" : "disabled") + '</b> &middot; ' +
      (ids.length ? (ids.length + " allowed id(s)") : "OPEN - any authenticated user") +
      ' &middot; runtime-only (ConfigMap not updated, lost on restart)</div>';
    h += '<div class="row">' +
      '<fluent-text-field id="newid" placeholder="numeric GitHub user id" style="width:260px"></fluent-text-field>' +
      '<fluent-button appearance="primary" id="addid">Add user</fluent-button></div>';
    if(ids.length){
      h += '<table><thead><tr><th>User ID</th><th></th></tr></thead><tbody>';
      ids.forEach(function(id){
        h += '<tr><td class="mono">' + esc(id) + '</td><td>' +
          '<fluent-button appearance="outline" data-rm="' + esc(id) +
          '" style="--accent-fill-rest:#c50f1f;--foreground-on-accent-rest:#fff">Remove</fluent-button>' +
          '</td></tr>';
      });
      h += '</tbody></table>';
    } else {
      h += '<div class="empty">Allowlist is empty (open mode).</div>';
    }
    v.innerHTML = h;
    function save(next){
      api("/admin/allowlist", {
        method:"POST", headers:{ "Content-Type":"application/json" },
        body: JSON.stringify({ allowedIds: next })
      }).then(function(){ refresh(); });
    }
    el("addid").addEventListener("click", function(){
      var fld = el("newid");
      var val = (fld.value || "").trim();
      if(!val) return;
      var next = ids.slice();
      if(next.indexOf(val) < 0) next.push(val);
      save(next);
    });
    Array.prototype.forEach.call(v.querySelectorAll("[data-rm]"), function(b){
      b.addEventListener("click", function(){
        var id = b.getAttribute("data-rm");
        save(ids.filter(function(x){ return x !== id; }));
      });
    });
  }

  function renderAudit(d){
    var rows = d.events || [];
    var v = el("view-audit");
    if(!rows.length){ v.innerHTML = '<h2>Audit Log</h2><div class="empty">No auth events yet.</div>'; return; }
    var h = '<h2>Audit Log</h2><div class="scroll"><table><thead><tr>' +
      '<th>Timestamp</th><th>Event</th><th>User</th><th>Task</th></tr></thead><tbody>';
    rows.forEach(function(e){
      var who = e.login ? (esc(e.login) + " (" + esc(e.userId) + ")")
        : (e.userId != null ? esc(e.userId) : '<span class="muted">-</span>');
      h += '<tr>' +
        '<td class="mono">' + esc(e.ts) + '</td>' +
        '<td>' + badge(e.event, e.event) + '</td>' +
        '<td>' + who + '</td>' +
        '<td class="mono" title="' + esc(e.taskId) + '">' +
        (e.taskId ? esc(trunc(e.taskId)) : '<span class="muted">-</span>') + '</td>' +
        '</tr>';
    });
    h += '</tbody></table></div>';
    v.innerHTML = h;
  }

  function renderPool(d){
    el("view-pool").innerHTML =
      '<h2>Pool</h2><div class="kpis">' +
      '<fluent-card class="kpi"><div class="n">' + esc(d.activeSessions) + '</div><div class="l">active sessions</div></fluent-card>' +
      '<fluent-card class="kpi"><div class="n">' + esc(d.terminatedSessions) + '</div><div class="l">terminated</div></fluent-card>' +
      '<fluent-card class="kpi"><div class="n">' + esc(d.totalSessions) + '</div><div class="l">total</div></fluent-card>' +
      '</div>';
  }

  function codeRow(id, text){
    return '<div class="codeblock"><code id="' + id + '">' + esc(text) + '</code>' +
      '<fluent-button appearance="neutral" data-copy="' + id + '">Copy</fluent-button></div>';
  }

  function copyText(text, btn){
    if(!(navigator.clipboard && navigator.clipboard.writeText)) return;
    navigator.clipboard.writeText(text).then(function(){
      var orig = btn.getAttribute("data-label") || btn.textContent;
      btn.setAttribute("data-label", orig);
      btn.textContent = "\u2713 Copied";
      setTimeout(function(){ btn.textContent = orig; }, 1200);
    });
  }

  function renderConnect(){
    var host = window.location.host;            // same host the admin UI is served from
    var mcUrl = "https://" + host + "/agents";
    var mcLine = "export COPILOT_MC_BASE_URL=" + mcUrl;
    var ghLine = "gh copilot -- --experimental --cloud";
    var fullCmd = mcLine + String.fromCharCode(10) + ghLine;
    var v = el("view-connect");

    v.innerHTML =
      '<h2>Connect</h2>' +

      // Sub-step 1 — Launch Azure Cloud Shell
      '<div class="cs-card">' +
        '<div class="cs-head"><span class="cs-num">1</span>' +
          '<span class="cs-prompt">&gt;_</span>' +
          '<span class="cs-title">Open Azure Cloud Shell</span></div>' +
        '<div class="cs-body">Browser-based terminal with <span class="mono">gh</span> and Azure CLI ' +
          'pre-installed. No local setup needed.</div>' +
        '<div class="cs-actions">' +
          '<fluent-button appearance="primary" id="cs-launch">Launch Cloud Shell &rarr;</fluent-button>' +
          '<fluent-button appearance="neutral" id="cs-launch-install">Open with install command</fluent-button>' +
        '</div>' +
        '<div class="cs-muted">Have a local terminal? Skip to step 2.</div>' +
      '</div>' +

      // Sub-step 2 — Install GitHub Copilot CLI
      '<div class="cs-card">' +
        '<div class="cs-head"><span class="cs-num">2</span>' +
          '<span class="cs-title">Install GitHub Copilot CLI</span></div>' +
        '<div class="cs-label">Run in Cloud Shell:</div>' +
        codeRow("cmd-install", "gh extension install github/gh-copilot") +
        '<div class="cs-muted">Already installed? Run ' +
          '<span class="mono">gh extension upgrade gh-copilot</span> first.</div>' +
      '</div>' +

      // Sub-step 3 — Authenticate
      '<div class="cs-card">' +
        '<div class="cs-head"><span class="cs-num">3</span>' +
          '<span class="cs-title">Authenticate</span></div>' +
        '<div class="cs-label">1. Authenticate with GitHub:</div>' +
        codeRow("cmd-auth", "gh auth login") +
      '</div>' +

      // Sub-step 4 — Connect to your sandbox
      '<div class="cs-card">' +
        '<div class="cs-head"><span class="cs-num">4</span>' +
          '<span class="cs-title">Connect to your sandbox</span></div>' +
        '<div class="cs-label">2. Connect to your Copilot Sandbox:</div>' +
        '<div class="codeblock"><code id="cmd-connect">' + esc(mcLine) + '<br>' + esc(ghLine) + '</code>' +
          '<fluent-button appearance="neutral" id="cmd-full-btn">Copy full command</fluent-button></div>' +
        '<div class="banner">Set <span class="mono">COPILOT_MC_BASE_URL</span> before running ' +
          '<span class="mono">gh copilot</span>. Add ' +
          '<span class="mono">export COPILOT_MC_BASE_URL=...</span> to your ' +
          '<span class="mono">~/.zshrc</span> or <span class="mono">~/.bashrc</span> to persist it.</div>' +
      '</div>';

    // Launch buttons → open Azure Cloud Shell in a new tab.
    el("cs-launch").addEventListener("click", function(){
      window.open("https://shell.azure.com/bash", "_blank", "noopener");
    });
    el("cs-launch-install").addEventListener("click", function(){
      window.open("https://shell.azure.com/bash#run=gh%20extension%20install%20github%2Fgh-copilot", "_blank", "noopener");
    });

    // Single-line copy buttons (install + auth).
    Array.prototype.forEach.call(v.querySelectorAll("[data-copy]"), function(b){
      b.addEventListener("click", function(){
        var src = el(b.getAttribute("data-copy"));
        copyText(src ? src.textContent : "", b);
      });
    });

    // Full two-line connect command.
    el("cmd-full-btn").addEventListener("click", function(){ copyText(fullCmd, el("cmd-full-btn")); });
  }

  function refresh(){
    if(!TOKEN){ showGate(); return; }
    if(activeTab === "connect"){ renderConnect(); setStatus("ok", false); return; }
    var map = {
      sessions:  ["/admin/sessions",  renderSessions],
      allowlist: ["/admin/allowlist", renderAllowlist],
      audit:     ["/admin/audit",     renderAudit],
      pool:      ["/admin/pool",      renderPool]
    };
    var entry = map[activeTab];
    if(!entry) return;
    api(entry[0]).then(function(d){
      entry[1](d);
      setStatus("ok - " + new Date().toLocaleTimeString(), false);
    }).catch(function(err){
      if(err.message !== "unauthorized") setStatus("error: " + err.message, true);
    });
  }

  function start(){
    showApp();
    refresh();
    if(timer) clearInterval(timer);
    timer = setInterval(refresh, 5000);
  }

  function signIn(){
    var t = (el("gate-token").value || "").trim();
    if(!t){ el("gate-err").textContent = "Token is required."; return; }
    TOKEN = t;
    sessionStorage.setItem("shim_admin_token", TOKEN);
    start();
  }

  // Wire the sign-in gate.
  el("gate-signin").addEventListener("click", signIn);
  el("gate-token").addEventListener("keydown", function(e){ if(e.key === "Enter") signIn(); });

  // Topbar buttons.
  el("btn-refresh").addEventListener("click", refresh);
  el("btn-logout").addEventListener("click", function(){
    sessionStorage.removeItem("shim_admin_token");
    TOKEN = "";
    if(timer){ clearInterval(timer); timer = null; }
    showGate();
  });

  // Tab changes (fluent-tabs emits 'change'; activeid is e.g. "tab-sessions").
  el("tabs").addEventListener("change", function(e){
    var id = (e.target && e.target.activeid) || el("tabs").activeid || "tab-sessions";
    activeTab = id.replace(/^tab-/, "");
    refresh();
  });

  // Boot: resume an existing session token, else show the gate.
  if(TOKEN) start(); else showGate();
})();
</script>
</body>
</html>`;

function handleAdminUi(req, res) {
  res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": Buffer.byteLength(ADMIN_HTML),
  });
  res.end(ADMIN_HTML);
}

// --------------------------------------------------------------------------
// POST /admin/cluster/install — apply missing components from the portal.
// RBAC: shim-sa has create/update/patch on sandboxtemplates + sandboxwarmpools.
// Agent-sandbox CRDs and controller must be installed externally (cluster-admin).
// Body: { component: 'sandbox-template'|'warmpool', confirm: bool }
//   confirm=false → preview (returns manifest that will be applied)
//   confirm=true  → applies and returns result
// --------------------------------------------------------------------------
async function handleAdminClusterInstall(_req, res, body) {
  const component = body && body.component;
  const confirm   = body && body.confirm === true;
  const ns        = POD_NAMESPACE;
  const extBase   = `/apis/${SANDBOX_API_GROUP}/${SANDBOX_API_VERSION}/namespaces/${ns}`;
  const podImage  = process.env.POD_IMAGE || "copilotsbxsab0618.azurecr.io/copilot-session:aks1";

  const INSTALLABLE = ["sandbox-template", "warmpool"];
  if (!INSTALLABLE.includes(component)) {
    sendJson(res, 400, { error: "invalid_component", detail: `installable: ${INSTALLABLE.join(", ")}` });
    return;
  }

  function sandboxTemplateManifest() {
    return {
      apiVersion: `${SANDBOX_API_GROUP}/${SANDBOX_API_VERSION}`,
      kind: "SandboxTemplate",
      metadata: { name: SANDBOX_TEMPLATE_NAME, namespace: ns, labels: { "app.kubernetes.io/part-of": "copilot-sandbox" } },
      spec: {
        envVarsInjectionPolicy: "Disallowed",
        podTemplate: {
          metadata: { labels: { app: "copilot-sandbox", "app.kubernetes.io/part-of": "copilot-sandbox" } },
          spec: {
            restartPolicy: "Never", automountServiceAccountToken: false, serviceAccountName: "sandbox-pod-sa",
            securityContext: { runAsNonRoot: true, runAsUser: 10001, runAsGroup: 10001, seccompProfile: { type: "RuntimeDefault" } },
            containers: [{
              name: "copilot-sandbox", image: podImage, imagePullPolicy: "IfNotPresent",
              ports: [{ name: "http", containerPort: 8080 }],
              readinessProbe: { httpGet: { path: "/health", port: 8080 }, initialDelaySeconds: 5, periodSeconds: 10, timeoutSeconds: 3, failureThreshold: 3 },
              livenessProbe:  { httpGet: { path: "/health", port: 8080 }, initialDelaySeconds: 10, periodSeconds: 30, timeoutSeconds: 3, failureThreshold: 3 },
              resources: { requests: { memory: "256Mi", cpu: "250m" }, limits: { memory: "1Gi", cpu: "1000m" } },
              volumeMounts: [{ name: "workspace", mountPath: "/workspace" }, { name: "bind-token", mountPath: "/var/run/secrets/bind", readOnly: true }],
              securityContext: { runAsNonRoot: true, runAsUser: 10001, allowPrivilegeEscalation: false, capabilities: { drop: ["ALL"] }, seccompProfile: { type: "RuntimeDefault" } },
            }],
            volumes: [
              { name: "workspace", emptyDir: {} },
              { name: "bind-token", downwardAPI: { defaultMode: 0o444, items: [
                { path: "token-hash", fieldRef: { fieldPath: `metadata.annotations['${ANNOT_TOKEN_HASH}']` } },
                { path: "claim",      fieldRef: { fieldPath: `metadata.annotations['${ANNOT_CLAIM}']` } },
              ]}},
            ],
          },
        },
      },
    };
  }

  function warmpoolManifest() {
    return {
      apiVersion: `${SANDBOX_API_GROUP}/${SANDBOX_API_VERSION}`,
      kind: "SandboxWarmPool",
      metadata: { name: SANDBOX_TEMPLATE_NAME, namespace: ns, labels: { "app.kubernetes.io/part-of": "copilot-sandbox" } },
      spec: { sandboxTemplateRef: { name: SANDBOX_TEMPLATE_NAME }, replicas: 2 },
    };
  }

  const manifest     = component === "sandbox-template" ? sandboxTemplateManifest() : warmpoolManifest();
  const resourcePath = component === "sandbox-template" ? `${extBase}/sandboxtemplates` : `${extBase}/sandboxwarmpools`;
  const resourceName = manifest.metadata.name;

  if (!confirm) {
    let existing = null;
    try { existing = await k8sRequest("GET", `${resourcePath}/${resourceName}`, null); } catch (_) {}
    sendJson(res, 200, { component, operation: existing ? "update" : "create", manifest });
    return;
  }

  try {
    let existing = null;
    try { existing = await k8sRequest("GET", `${resourcePath}/${resourceName}`, null); } catch (_) {}
    let result, operation;
    if (existing) {
      manifest.metadata.resourceVersion = existing.metadata.resourceVersion;
      result    = await k8sRequest("PUT", `${resourcePath}/${resourceName}`, manifest);
      operation = "updated";
    } else {
      result    = await k8sRequest("POST", resourcePath, manifest);
      operation = "created";
    }
    console.log(`[shim:admin] cluster/install ${component} → ${operation}`);
    sendJson(res, 200, { ok: true, operation, name: result.metadata && result.metadata.name });
  } catch (err) {
    console.error(`[shim:admin] cluster/install ${component} error: ${err.message}`);
    sendJson(res, 500, { error: "install_failed", detail: err.message });
  }
}

// Returns real Kubernetes cluster component status by querying the in-cluster API.
// Runs all checks in parallel; each check is isolated so one failure never blocks others.
async function handleAdminClusterStatus(_req, res) {
  const ns = POD_NAMESPACE;
  const extBase = `/apis/${SANDBOX_API_GROUP}/${SANDBOX_API_VERSION}/namespaces/${ns}`;
  const coreBase = `/apis/agents.x-k8s.io/v1alpha1/namespaces/${ns}`;
  const gatewayBase = process.env.GATEWAY_BASE_URL
    || "http://sandbox-router-svc.sandbox-router.svc.cluster.local:8080";

  // Probe the sandbox-router's OWN /healthz so the admin UI reflects actual
  // router health (timed, best-effort). A short timeout keeps a hung router from
  // blocking the whole status response. When GATEWAY_BASE_URL is unset we report
  // "missing" rather than guessing the router is fine.
  async function probeRouter() {
    if (!process.env.GATEWAY_BASE_URL) {
      return { status: "missing", detail: "GATEWAY_BASE_URL unset", ready: 0 };
    }
    const started = Date.now();
    try {
      const r = await fetch(`${gatewayBase}/healthz`, { signal: AbortSignal.timeout(2000) });
      const ms = Date.now() - started;
      if (r.status === 200) return { status: "ok", detail: `Reachable (${ms} ms)`, ready: 1 };
      return { status: "error", detail: `HTTP ${r.status} (${ms} ms)`, ready: 0 };
    } catch (e) {
      const ms = Date.now() - started;
      let why = (e && e.message) ? e.message : "unreachable";
      if (e && e.name === "TimeoutError") why = `timeout after ${ms} ms`;
      else if (e && e.cause && String(e.cause).includes("ECONNREFUSED")) why = "connection refused";
      return { status: "error", detail: why, ready: 0 };
    }
  }

  const [claimsR, poolsR, templatesR, sandboxesR, routerR] = await Promise.allSettled([
    k8sRequest("GET", `${extBase}/sandboxclaims?limit=200`, null),
    k8sRequest("GET", `${extBase}/sandboxwarmpools`, null),
    k8sRequest("GET", `${extBase}/sandboxtemplates`, null),
    k8sRequest("GET", `${coreBase}/sandboxes`, null),
    probeRouter(),
  ]);

  function settled(r) { return r.status === "fulfilled" ? r.value : null; }
  function errMsg(r)   { return r.status === "rejected"  ? (r.reason && r.reason.message) || "error" : null; }

  const claims    = settled(claimsR)    || {};
  const pools     = settled(poolsR)     || {};
  const templates = settled(templatesR) || {};
  const sandboxes = settled(sandboxesR) || {};
  const router    = settled(routerR)    || { status: "error", detail: errMsg(routerR) || "unreachable", ready: 0 };

  const crdOk = claimsR.status === "fulfilled";
  const claimItems = claims.items || [];
  const poolItems  = pools.items  || [];
  const tplItems   = templates.items || [];
  const sbxItems   = sandboxes.items || [];

  // SandboxWarmPool named by WARMPOOL (env default = "default")
  const namedPool = poolItems.find(p => p.metadata && p.metadata.name === WARMPOOL)
                 || poolItems[0] || null;
  const poolDesired = (namedPool && namedPool.spec && namedPool.spec.replicas) || 0;
  const poolReady   = (namedPool && namedPool.status && (namedPool.status.readyReplicas !== undefined
    ? namedPool.status.readyReplicas
    : namedPool.status.availableReplicas)) || 0;

  // SandboxTemplate
  const namedTpl = tplItems.find(t => t.metadata && t.metadata.name === SANDBOX_TEMPLATE_NAME)
                || tplItems[0] || null;

  // Sandboxes — count by phase/ready
  const readySbx    = sbxItems.filter(s => {
    if (!s.status) return false;
    if (s.status.phase === "Running") return true;
    const c = (s.status.conditions || []).find(x => x.type === "Ready");
    return c && c.status === "True";
  });
  const pendingSbx  = sbxItems.filter(s => s.status && s.status.phase === "Pending");
  const claimedSbx  = sbxItems.filter(s => s.status && s.status.phase === "Claimed");

  // Active SandboxClaims (user sessions in progress)
  const activeClaims = claimItems.filter(c => {
    const phase = c.status && c.status.phase;
    return phase && phase !== "Completed" && phase !== "Failed";
  });

  const components = [
    {
      id: "agent-sandbox-crds",
      name: "Agent Sandbox CRDs",
      status: crdOk ? "ok" : "error",
      detail: crdOk
        ? "sandboxclaims, sandboxtemplates, sandboxwarmpools, sandboxes"
        : `API unreachable: ${errMsg(claimsR)}`,
      step: 1,
      installStep: "agent-sandbox-core",
    },
    {
      id: "sandbox-template",
      name: `SandboxTemplate (${SANDBOX_TEMPLATE_NAME})`,
      status: namedTpl ? "ok" : (templatesR.status === "fulfilled" ? "missing" : "error"),
      detail: namedTpl
        ? `Found — image tag set in spec`
        : (templatesR.status === "fulfilled"
          ? "Not found — run: bash scripts/aks/20-deploy.sh"
          : `Error: ${errMsg(templatesR)}`),
      step: 2,
      installStep: "deploy",
    },
    {
      id: "sandbox-warmpool",
      name: `SandboxWarmPool (${WARMPOOL})`,
      status: namedPool
        ? (poolReady > 0 ? "ok" : (poolDesired > 0 ? "warning" : "unknown"))
        : (poolsR.status === "fulfilled" ? "missing" : "error"),
      detail: namedPool
        ? `${poolReady}/${poolDesired} replicas ready`
        : (poolsR.status === "fulfilled"
          ? "Not found — run: kubectl apply -f k8s/sandbox-warmpool.yaml"
          : `Error: ${errMsg(poolsR)}`),
      step: 2,
      installStep: "warmpool",
    },
    {
      id: "warm-sandboxes",
      name: "Warm Pods (Sandboxes)",
      status: readySbx.length > 0 ? "ok" : (sbxItems.length > 0 ? "warning" : "missing"),
      detail: sbxItems.length === 0
        ? "No sandboxes found (pool not yet filling)"
        : `${readySbx.length} ready, ${pendingSbx.length} pending, ${claimedSbx.length} claimed (${sbxItems.length} total)`,
      step: 2,
      installStep: null,
    },
    {
      id: "sandbox-router",
      label: "Sandbox Router",
      status: router.status,
      detail: router.detail,
      ready: router.ready,
      desired: 1,
    },
    {
      id: "shim",
      name: "Shim Service",
      status: "ok",
      detail: `Running — ${sessions.size} active session(s), K8S_MODE=${process.env.K8S_MODE || "false"}`,
      step: 3,
      installStep: null,
    },
  ];

  sendJson(res, 200, {
    namespace: ns,
    components,
    warmPool: {
      name: namedPool ? namedPool.metadata.name : WARMPOOL,
      desired: poolDesired,
      ready: poolReady,
      total: sbxItems.length,
      claimed: claimedSbx.length,
    },
    activeSessions: sessions.size,
    activeClaims: activeClaims.length,
  });
}

// Dispatch an /admin/* request. Returns true if the request was an admin route
// (and a response was sent); false if it is not an admin path. The UI page is
// open; all API routes require ADMIN_TOKEN.
async function handleAdmin(req, res, parsedBody) {
  const p = (req.url || "").split("?")[0].replace(/\/+$/, "");
  if (p !== "/admin" && !p.startsWith("/admin/")) return false;

  // UI page — served without the token gate so it can prompt for one.
  if (req.method === "GET" && (p === "/admin" || p === "/admin/ui")) {
    handleAdminUi(req, res);
    return true;
  }

  // Everything else under /admin/* is an API route → require ADMIN_TOKEN.
  if (!(await requireAdminAuth(req, res))) return true;

  const delM = p.match(/^\/admin\/sessions\/([^/]+)$/);
  if (req.method === "GET" && p === "/admin/sessions") { handleAdminSessions(req, res); return true; }
  if (req.method === "DELETE" && delM) { handleAdminDeleteSession(req, res, delM[1]); return true; }
  if (req.method === "GET" && p === "/admin/allowlist") { handleAdminGetAllowlist(req, res); return true; }
  if (req.method === "POST" && p === "/admin/allowlist") { handleAdminSetAllowlist(req, res, parsedBody); return true; }
  if (req.method === "GET" && p === "/admin/pool") { await handleAdminPool(req, res); return true; }
  if (req.method === "GET" && p === "/admin/audit") { handleAdminAudit(req, res); return true; }
  if (req.method === "GET" && p === "/admin/cluster/status") { await handleAdminClusterStatus(req, res); return true; }
  if (req.method === "GET" && p === "/admin/llm-config") { handleAdminGetLlmConfig(req, res); return true; }
  if (req.method === "POST" && p === "/admin/llm-config") { handleAdminSetLlmConfig(req, res, parsedBody); return true; }
  if (req.method === "POST" && p === "/admin/cluster/install") { await handleAdminClusterInstall(req, res, parsedBody); return true; }

  sendJson(res, 404, { error: "not_found", detail: `no admin route for ${req.method} ${p}` });
  return true;
}

const server = http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("error", (err) => {
    console.error(`[shim] request stream error: ${err.message}`);
  });
  req.on("end", () => {
    let rawBody = "";
    try {
      rawBody = Buffer.concat(chunks).toString("utf8");
    } catch (_e) {
      rawBody = "";
    }
    const parsedBody = tryParseJson(rawBody);

    // Redact secrets (Authorization header + github_token/body credentials) at
    // the CONSTRUCTION point. redactSecrets returns a DEEP COPY, so this record
    // never references the real req.headers — every downstream logBlock/persist
    // sink that receives requestRecord is therefore safe. The real github_token
    // is still read directly from req.headers in handleCreateTask (untouched).
    const requestRecord = redactSecrets({
      timestamp: nowIso(),
      method: req.method,
      url: req.url,
      httpVersion: req.httpVersion,
      remoteAddress: req.socket && req.socket.remoteAddress,
      headers: req.headers,
      bodyRaw: rawBody,
      bodyJson: parsedBody !== undefined ? parsedBody : null,
    });

    // Verbose stdout dump of every request.
    logBlock(`HTTP ${req.method} ${req.url}`, requestRecord);

    // Proxy mode: forward everything to the real GitHub API and return the
    // unmodified response. The full round-trip is logged to shim-logs/.
    if (PROXY_TARGET) {
      proxyRequest(req, res, rawBody);
      return;
    }

    // Never let a handler crash the server.
    // Wrapped in an async IIFE so token introspection can be awaited.
    (async () => {
      try {
        const m = matchPath(req.url);

        // Admin API + UI gate (shim v1.3) — handled BEFORE the GitHub identity
        // auth gate so /admin/* uses its own ADMIN_TOKEN, not a GitHub token.
        if (await handleAdmin(req, res, parsedBody)) return;

        // GitHub Token Auth gate — verify identity before dispatching (skip /healthz).
        // When GITHUB_TOKEN_AUTH is unset/0 (default), principal stays null and
        // all ownership checks are bypassed, preserving the existing dev flow.
        let principal = null;
        if (GITHUB_TOKEN_AUTH && m.route !== "healthz") {
          const ar = await enforceAuth(req, res);
          if (!ar.ok) return; // response already sent
          principal = ar.principal;
        }

        if (req.method === "GET" && m.route === "healthz") {
          sendJson(res, 200, { status: "ok", sessions: sessions.size });
        } else if (req.method === "POST" && m.route === "allocate") {
          handleCreateTask(req, res, parsedBody, rawBody, requestRecord, principal);
        } else if (req.method === "POST" && m.route === "inject") {
          handleInject(req, res, m.taskId, parsedBody, requestRecord, principal);
        } else if (req.method === "GET" && m.route === "getTask") {
          handleGetTask(req, res, m.taskId, requestRecord, principal);
        } else if (req.method === "GET" && m.route === "events") {
          handleEvents(req, res, m.taskId, requestRecord, principal);
        } else if (req.method === "POST" && m.route === "steer") {
          handleSteer(req, res, m.taskId, parsedBody, requestRecord, principal);
        } else if (req.method === "POST" && m.route === "rpc") {
          handleRpc(req, res, m.taskId, parsedBody, requestRecord, principal);
        } else if (req.method === "GET" && m.route === "rpcResult") {
          handleGetRpcResult(req, res, m.taskId, m.reqId, requestRecord, principal);
        } else {
          handleCatchAll(req, res, parsedBody, rawBody, requestRecord);
        }
      } catch (err) {
        console.error(`[shim] handler error: ${err.stack || err.message}`);
        persist("handler-error", { request: requestRecord, error: String(err && err.stack) });
        try {
          if (!res.headersSent) sendJson(res, 500, { error: "internal shim error" });
          else res.end();
        } catch (_e2) {
          /* ignore */
        }
      }
    })().catch((err) => {
      console.error(`[shim] async handler fatal: ${err.stack || err.message}`);
      try {
        if (!res.headersSent) sendJson(res, 500, { error: "internal shim error" });
        else res.end();
      } catch (_e2) { /* ignore */ }
    });
  });
});

// --------------------------------------------------------------------------
// WebSocket upgrade handling (RFC 6455 handshake + manual frame parsing)
// --------------------------------------------------------------------------

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

function wsAcceptKey(key) {
  return crypto
    .createHash("sha1")
    .update(key + WS_GUID)
    .digest("base64");
}

// Decode a single WebSocket frame from a buffer. Returns { fin, opcode, payload, rest } or null if incomplete.
function decodeFrame(buf) {
  if (buf.length < 2) return null;
  const b0 = buf[0];
  const b1 = buf[1];
  const fin = (b0 & 0x80) !== 0;
  const opcode = b0 & 0x0f;
  const masked = (b1 & 0x80) !== 0;
  let len = b1 & 0x7f;
  let offset = 2;

  if (len === 126) {
    if (buf.length < offset + 2) return null;
    len = buf.readUInt16BE(offset);
    offset += 2;
  } else if (len === 127) {
    if (buf.length < offset + 8) return null;
    // Only support payloads < 2^53 for this PoC.
    const high = buf.readUInt32BE(offset);
    const low = buf.readUInt32BE(offset + 4);
    len = high * 0x100000000 + low;
    offset += 8;
  }

  let maskKey;
  if (masked) {
    if (buf.length < offset + 4) return null;
    maskKey = buf.slice(offset, offset + 4);
    offset += 4;
  }

  if (buf.length < offset + len) return null;
  let payload = buf.slice(offset, offset + len);
  if (masked && maskKey) {
    const out = Buffer.alloc(len);
    for (let i = 0; i < len; i++) out[i] = payload[i] ^ maskKey[i % 4];
    payload = out;
  }
  return { fin, opcode, payload, rest: buf.slice(offset + len) };
}

// Encode an unmasked server->client frame.
function encodeFrame(opcode, payload) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload || "", "utf8");
  const len = data.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeUInt32BE(Math.floor(len / 0x100000000), 2);
    header.writeUInt32BE(len >>> 0, 6);
  }
  header[0] = 0x80 | (opcode & 0x0f);
  return Buffer.concat([header, data]);
}

const OPCODE = { CONT: 0x0, TEXT: 0x1, BINARY: 0x2, CLOSE: 0x8, PING: 0x9, PONG: 0xa };

// Factor out the actual WebSocket handshake + frame loop so the auth gate can
// call it after verification is complete.
function completeWsUpgrade(req, socket, head) {
  const key = req.headers["sec-websocket-key"];
  if (!key) {
    console.log("[shim] upgrade missing Sec-WebSocket-Key — rejecting with 400");
    socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
    socket.destroy();
    return;
  }

  const accept = wsAcceptKey(key);
  const responseHeaders = [
    "HTTP/1.1 101 Switching Protocols",
    "Upgrade: websocket",
    "Connection: Upgrade",
    `Sec-WebSocket-Accept: ${accept}`,
  ];
  // Echo a requested subprotocol if present (best-effort; keeps client happy).
  const proto = req.headers["sec-websocket-protocol"];
  if (proto) {
    const first = String(proto).split(",")[0].trim();
    if (first) responseHeaders.push(`Sec-WebSocket-Protocol: ${first}`);
  }
  responseHeaders.push("\r\n");

  socket.write(responseHeaders.join("\r\n"));
  console.log(`[shim] >>> WebSocket upgrade ACCEPTED for ${req.url} (101 Switching Protocols)`);

  let buffer = head && head.length ? Buffer.from(head) : Buffer.alloc(0);

  socket.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    // Process as many complete frames as available.
    // eslint-disable-next-line no-constant-condition
    while (true) {
      let frame;
      try {
        frame = decodeFrame(buffer);
      } catch (err) {
        console.error(`[shim] ws frame decode error: ${err.message}`);
        buffer = Buffer.alloc(0);
        break;
      }
      if (!frame) break;
      buffer = frame.rest;

      const opName =
        Object.keys(OPCODE).find((k) => OPCODE[k] === frame.opcode) || `0x${frame.opcode.toString(16)}`;
      const isText = frame.opcode === OPCODE.TEXT;
      const frameRecord = {
        direction: "received",
        opcode: frame.opcode,
        opcodeName: opName,
        fin: frame.fin,
        length: frame.payload.length,
        payloadText: isText ? frame.payload.toString("utf8") : undefined,
        payloadHex: !isText ? frame.payload.toString("hex").slice(0, 4096) : undefined,
      };
      logBlock(`WS FRAME recv ${opName}`, frameRecord);
      persist("ws-frame", { url: req.url, frame: frameRecord });

      if (frame.opcode === OPCODE.PING) {
        try {
          socket.write(encodeFrame(OPCODE.PONG, frame.payload));
          console.log("[shim] replied PONG to PING");
        } catch (_e) {
          /* ignore */
        }
      } else if (frame.opcode === OPCODE.CLOSE) {
        console.log("[shim] received CLOSE frame — echoing close and ending socket");
        try {
          socket.write(encodeFrame(OPCODE.CLOSE, frame.payload));
        } catch (_e) {
          /* ignore */
        }
        socket.end();
        break;
      }
      // For TEXT/BINARY we deliberately do NOT close — stay connected to observe.
    }
  });

  socket.on("error", (err) => {
    console.error(`[shim] ws socket error: ${err.message}`);
    persist("ws-error", { url: req.url, error: err.message });
  });
  socket.on("close", () => {
    console.log(`[shim] WebSocket connection closed for ${req.url}`);
    persist("ws-close", { url: req.url, timestamp: nowIso() });
  });
}

server.on("upgrade", (req, socket, head) => {
  const record = redactSecrets({
    timestamp: nowIso(),
    url: req.url,
    method: req.method,
    httpVersion: req.httpVersion,
    headers: req.headers,
    headPreviewHex: head && head.length ? head.toString("hex") : "",
  });
  logBlock(`WS UPGRADE ${req.url}`, record);
  persist("ws-upgrade", { request: record });

  // Auth gate — when GITHUB_TOKEN_AUTH=1 verify identity + task ownership
  // before completing the RFC 6455 handshake.
  if (GITHUB_TOKEN_AUTH) {
    const token = extractBearer(req);
    verifyBearer(token).then((result) => {
      const wsTaskId = taskIdFromUrl(req.url);
      if (!result.ok) {
        recordAudit("auth_denied", result.principal || null, wsTaskId);
        socketReject(socket, result.status, result.error);
        return;
      }
      const principal = result.principal;
      // Allowlist check — same semantics as enforceAuth (identity_not_allowed).
      if (!principalIsAllowed(principal)) {
        recordAudit("auth_blocked", principal, wsTaskId);
        console.log(`[shim:auth] WS identity_not_allowed: id=${principal.id} login=${principal.login}`);
        socketReject(socket, 403, "identity_not_allowed");
        return;
      }
      recordAudit("auth_ok", principal, wsTaskId);
      // Check task ownership when the WS URL carries a task id.
      const p = (req.url || "").split("?")[0].replace(/\/+$/, "");
      const wsTaskM = p.match(/^\/(agents\/)?tasks\/([^/]+)/);
      if (wsTaskM) {
        const wsTaskId = wsTaskM[2];
        const session = sessions.get(wsTaskId);
        if (!session) {
          socketReject(socket, 404, "Not Found");
          return;
        }
        if (session.owner !== null && session.owner !== undefined && session.owner !== principal.id) {
          socketReject(socket, 403, "Forbidden");
          return;
        }
      }
      completeWsUpgrade(req, socket, head);
    }).catch((err) => {
      console.error(`[shim:auth] WS auth error: ${err.message}`);
      socketReject(socket, 503, "Service Unavailable");
    });
    return; // wait for async result before completing handshake
  }

  // Auth disabled — complete the handshake immediately.
  completeWsUpgrade(req, socket, head);
});

// --------------------------------------------------------------------------
// Robustness: never crash the process.
// --------------------------------------------------------------------------

server.on("clientError", (err, socket) => {
  console.error(`[shim] clientError: ${err.message}`);
  try {
    if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
  } catch (_e) {
    /* ignore */
  }
});

process.on("uncaughtException", (err) => {
  console.error(`[shim] uncaughtException: ${err.stack || err.message}`);
  persist("uncaught-exception", { error: String(err && err.stack) });
});
process.on("unhandledRejection", (reason) => {
  console.error(`[shim] unhandledRejection: ${reason}`);
  persist("unhandled-rejection", { reason: String(reason) });
});

server.listen(PORT, () => {
  console.log(`[shim] Copilot sandbox shim v1.1 listening on http://localhost:${PORT}`);
  console.log(`[shim] Set: COPILOT_MC_BASE_URL=http://localhost:${PORT}/agents`);
  if (GITHUB_TOKEN_AUTH) {
    console.log(`[shim] AUTH ON  — GITHUB_TOKEN_AUTH=1: verified GitHub identity + per-task ownership on /agents/* (max ${MAX_TASKS_PER_PRINCIPAL} tasks/principal)`);
    console.log(`[shim]   introspection: ${GITHUB_API_BASE_URL}/user (5 s timeout, 60 s pos / 10 s neg cache)`);
    if (GITHUB_ALLOWED_USER_IDS.size > 0) {
      console.log(`[shim]   allowlist: ${GITHUB_ALLOWED_USER_IDS.size} id(s) (GITHUB_ALLOWED_USER_IDS) — others → 403 identity_not_allowed`);
    } else {
      console.log(`[shim]   allowlist: OPEN — any authenticated principal may proceed (GITHUB_ALLOWED_USER_IDS unset/empty)`);
    }
    console.log(`[shim]   Supply a genuine GitHub OAuth token (gho_…) via COPILOT_MC_ACCESS_TOKEN or copilot auth login.`);
  } else {
    console.log(`[shim] AUTH OFF — GITHUB_TOKEN_AUTH unset (default): stub/local/k3d dev flow unchanged`);
  }
  if (ADMIN_TOKEN) {
    console.log(`[shim] ADMIN ON  — /admin/ UI + /admin/* API gated by ADMIN_TOKEN (separate from GitHub auth)`);
  } else {
    console.log(`[shim] ADMIN OFF — ADMIN_TOKEN unset: /admin/* API returns 401 (UI page still served but inert)`);
  }
  if (K8S_MODE) {
    console.log(`[shim] K8S MODE / agent-sandbox — SandboxClaim warmpool=${WARMPOOL} template=${SANDBOX_TEMPLATE_NAME} ns=${POD_NAMESPACE} (api=${SANDBOX_API_VERSION})`);
    console.log(`[shim]   /bind: DIRECT shim→pod :${SANDBOX_PORT} (Bearer T, hash-in-annotation)`);
    console.log(`[shim]   session traffic: ${GATEWAY_BASE_URL ? `via Gateway ${GATEWAY_BASE_URL} (X-Sandbox-ID + X-Sandbox-Port:${SANDBOX_PORT})` : "DIRECT to pod (set GATEWAY_BASE_URL to route via the router)"}`);
  } else if (POD_BASE_URL) {
    console.log(`[shim] POD MODE — backend at ${POD_BASE_URL} (steer→/message, poll /events every ${POD_POLL_INTERVAL_MS}ms)`);
  } else {
    console.log(`[shim] No POD_BASE_URL set — running in stub mode`);
  }
  console.log(`[shim] Routes:`);
  console.log(`[shim]   GET    /healthz                             → liveness/readiness probe`);
  console.log(`[shim]   POST   /agents/tasks                       → allocate session`);
  console.log(`[shim]   GET    /agents/tasks/{id}                  → full task object`);
  console.log(`[shim]   GET    /agents/tasks/{id}/events           → event stream (session.start + idle)`);
  console.log(`[shim]   POST   /agents/tasks/{id}/steer            → receive user input`);
  console.log(`[shim]   POST   /agents/tasks/{id}/rpc              → async RPC submit (returns {id})`);
  console.log(`[shim]   GET    /agents/tasks/{id}/rpc/{reqId}      → fetch RPC result`);
  console.log("[shim] Waiting for connections...");
});

// --------------------------------------------------------------------------
// 2-hour TTL sweep — runs every 10 minutes. Cleans up stale sessions.
// --------------------------------------------------------------------------
const SESSION_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
setInterval(() => {
  const now = Date.now();
  for (const [taskId, session] of sessions) {
    const age = now - new Date(session.createdAt).getTime();
    if (age > SESSION_TTL_MS) {
      console.log(`[shim] TTL sweep: cleaning up stale session ${taskId} (age=${Math.round(age / 60000)}min)`);
      cleanupSession(taskId);
    }
  }
}, 10 * 60 * 1000).unref();
