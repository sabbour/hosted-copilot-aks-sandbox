#!/usr/bin/env node
"use strict";

/*
 * Focused auth test — GITHUB_TOKEN_AUTH mode (shim v1.1)
 *
 * Uses a local mock GitHub API server (zero calls to github.com).
 * Spawns the shim as a child process with GITHUB_TOKEN_AUTH=1.
 *
 * Assertions:
 *   (a) empty bearer          → 401
 *   (b) mock-valid token      → task creates, 201
 *   (c) different principal on /events for that task → 403
 *   (d) mock-invalid token    → 401
 *   (e) mock 5xx              → 503
 */

const http = require("http");
const net  = require("net");
const { spawn } = require("child_process");
const path = require("path");

const MOCK_GH_PORT = 19191;
const SHIM_PORT    = 19292;
const SHIM_PORT_B  = 19293;  // used for allowlist test phases

let mockServer, shimProc;
let passed = 0, failed = 0;

// ── HTTP helper ───────────────────────────────────────────────────────────────
function httpRequest(opts, bodyStr) {
  return new Promise((resolve, reject) => {
    const req = http.request(opts, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        let parsed = null;
        try { parsed = JSON.parse(Buffer.concat(chunks).toString()); } catch (_) {}
        resolve({ status: res.statusCode, body: parsed });
      });
    });
    req.on("error", reject);
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

// ── Assert helper ─────────────────────────────────────────────────────────────
function assert(label, actual, expected) {
  if (actual === expected) {
    console.log(`  ✓  ${label}`);
    passed++;
  } else {
    console.error(`  ✗  ${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    failed++;
  }
}

// ── Raw WebSocket upgrade helper ──────────────────────────────────────────────
// Opens a raw TCP connection and sends an HTTP upgrade request.
// Returns { status: number, upgraded: boolean }.
// Uses net.createConnection so we see whatever status the shim writes
// (including socketReject 4xx) without the http module suppressing it.
function wsUpgradeRaw(port, token, urlPath = "/agents/ws") {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: "127.0.0.1", port });
    let raw = "";
    let resolved = false;

    const finish = (result) => {
      if (resolved) return;
      resolved = true;
      socket.destroy();
      resolve(result);
    };

    socket.on("connect", () => {
      const lines = [
        `GET ${urlPath} HTTP/1.1`,
        `Host: 127.0.0.1:${port}`,
        "Connection: Upgrade",
        "Upgrade: websocket",
        "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
        "Sec-WebSocket-Version: 13",
      ];
      if (token) lines.push(`Authorization: Bearer ${token}`);
      socket.write(lines.join("\r\n") + "\r\n\r\n");
    });

    socket.on("data", (chunk) => {
      raw += chunk.toString();
      const m = raw.match(/^HTTP\/1\.1 (\d+)/);
      if (m) finish({ status: parseInt(m[1], 10), upgraded: parseInt(m[1], 10) === 101 });
    });

    socket.on("error", (err) => { if (!resolved) reject(err); });
    socket.on("close", () => { if (!resolved) reject(new Error("Connection closed before HTTP status")); });
    setTimeout(() => { if (!resolved) { socket.destroy(); reject(new Error("wsUpgrade timeout")); } }, 3000);
  });
}


//   valid-token   → { id: 42, login: "alice" }
//   valid-token-b → { id: 43, login: "bob"   }
//   bad-token     → 401
//   error-token   → 500
//   anything else → 401
function startMockGithub() {
  return new Promise((resolve) => {
    mockServer = http.createServer((req, res) => {
      if (req.url !== "/user") {
        res.writeHead(404); res.end("{}"); return;
      }
      const auth  = (req.headers["authorization"] || "").trim();
      const token = auth.replace(/^Bearer\s+/i, "").trim();

      if (token === "error-token") {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ message: "Internal Server Error" }));
        return;
      }
      if (token === "valid-token") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ id: 42, login: "alice" }));
        return;
      }
      if (token === "valid-token-b") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ id: 43, login: "bob" }));
        return;
      }
      // bad-token and all others
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ message: "Bad credentials" }));
    });

    mockServer.listen(MOCK_GH_PORT, "127.0.0.1", () => {
      console.log(`[mock-gh] Listening on 127.0.0.1:${MOCK_GH_PORT}`);
      resolve();
    });
  });
}

// ── Shim process ──────────────────────────────────────────────────────────────
function startShim(extraEnv = {}, port = SHIM_PORT) {
  return new Promise((resolve, reject) => {
    shimProc = spawn(
      process.execPath,
      [path.join(__dirname, "server.js")],
      {
        env: {
          ...process.env,
          PORT:                String(port),
          GITHUB_TOKEN_AUTH:   "1",
          GITHUB_API_BASE_URL: `http://127.0.0.1:${MOCK_GH_PORT}`,
          // No K8S_MODE, no POD_BASE_URL → stub mode
          ...extraEnv,
        },
        stdio: ["ignore", "pipe", "pipe"],
      }
    );

    let ready = false;
    const onData = (chunk) => {
      const text = chunk.toString();
      if (!ready && text.includes("listening on")) {
        ready = true;
        resolve();
      }
    };
    shimProc.stdout.on("data", onData);
    shimProc.stderr.on("data", onData);
    shimProc.on("error", reject);
    shimProc.on("exit", (code) => {
      if (!ready) reject(new Error(`shim exited early (code ${code})`));
    });
    setTimeout(() => { if (!ready) reject(new Error("shim did not start within 5 s")); }, 5000);
  });
}

// Poll /healthz until the shim is ready (up to maxMs).
async function waitReady(port = SHIM_PORT, maxMs = 3000) {
  const deadline = Date.now() + maxMs;
  while (Date.now() < deadline) {
    try {
      await httpRequest({ hostname: "127.0.0.1", port, path: "/healthz", method: "GET" });
      return;
    } catch (_) {
      await new Promise(r => setTimeout(r, 100));
    }
  }
  throw new Error(`/healthz not reachable within 3 s on port ${port}`);
}

// POST /agents/tasks (no Authorization header → token = null omits header).
function createTask(token, port = SHIM_PORT) {
  const body    = JSON.stringify({ repositories: [{ owner: "test", name: "repo" }] });
  const headers = { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) };
  if (token) headers["Authorization"] = `Bearer ${token}`;
  return httpRequest(
    { hostname: "127.0.0.1", port, path: "/agents/tasks", method: "POST", headers },
    body
  );
}

// ── Cleanup ───────────────────────────────────────────────────────────────────
function stopShim() {
  if (shimProc) { shimProc.kill(); shimProc = null; }
}

function cleanup() {
  stopShim();
  if (mockServer) { mockServer.close(); mockServer = null; }
}

// ── Tests ─────────────────────────────────────────────────────────────────────
async function runTests() {
  // ── (a) Empty bearer → 401 ──────────────────────────────────────────────────
  console.log("\n── (a) empty bearer → 401 ─────────────────────────────────────────");
  const a = await createTask(null);
  assert("status 401",           a.status,        401);
  assert("error = unauthorized", a.body && a.body.error, "unauthorized");

  // ── (b) Mock-valid token → 201 task ─────────────────────────────────────────
  console.log("\n── (b) mock-valid token → 201 task ────────────────────────────────");
  const b = await createTask("valid-token");
  assert("status 201",     b.status, 201);
  assert("response has id", !!(b.body && b.body.id), true);
  const taskId = b.body && b.body.id;

  // ── (c) Different principal on /events → 403 ────────────────────────────────
  console.log("\n── (c) different principal /events → 403 ──────────────────────────");
  const c = await httpRequest({
    hostname: "127.0.0.1",
    port:     SHIM_PORT,
    path:     `/agents/tasks/${taskId}/events`,
    method:   "GET",
    headers:  { Authorization: "Bearer valid-token-b" },
  });
  assert("status 403",          c.status,             403);
  assert("error = forbidden",   c.body && c.body.error, "forbidden");

  // Same test using /steer (another task-scoped endpoint)
  const steerBody = JSON.stringify({ type: "user_message", content: "hello" });
  const cs = await httpRequest({
    hostname: "127.0.0.1",
    port:     SHIM_PORT,
    path:     `/agents/tasks/${taskId}/steer`,
    method:   "POST",
    headers:  { Authorization: "Bearer valid-token-b", "Content-Type": "application/json", "Content-Length": Buffer.byteLength(steerBody) },
  }, steerBody);
  assert("steer 403 for wrong principal", cs.status, 403);

  // ── (d) Mock-invalid token → 401 ────────────────────────────────────────────
  console.log("\n── (d) mock-invalid token → 401 ───────────────────────────────────");
  const d = await createTask("bad-token");
  assert("status 401",           d.status,             401);
  assert("error = unauthorized", d.body && d.body.error, "unauthorized");

  // ── (e) Mock 5xx → 503 ──────────────────────────────────────────────────────
  console.log("\n── (e) mock 5xx → 503 ─────────────────────────────────────────────");
  const e = await createTask("error-token");
  assert("status 503",               e.status,             503);
  assert("error = auth_unavailable", e.body && e.body.error, "auth_unavailable");

  // ── Extra: owner CAN access their own task events ───────────────────────────
  console.log("\n── (bonus) owner accesses own task → 200 ──────────────────────────");
  const own = await httpRequest({
    hostname: "127.0.0.1",
    port:     SHIM_PORT,
    path:     `/agents/tasks/${taskId}/events`,
    method:   "GET",
    headers:  { Authorization: "Bearer valid-token" },
  });
  assert("status 200 for owner", own.status, 200);
}

// ── Allowlist tests ───────────────────────────────────────────────────────────
async function runAllowlistTests() {
  const port = SHIM_PORT_B;

  // ── (f) Non-empty allowlist: alice (id=42) allowed, bob (id=43) denied ───────
  console.log("\n── (f) GITHUB_ALLOWED_USER_IDS=42: allowed vs denied ───────────────");
  stopShim();
  await startShim({ GITHUB_ALLOWED_USER_IDS: "42" }, port);
  await waitReady(port);

  // (f-a) Allowed principal (alice, id=42) creates task → 201
  const fa = await createTask("valid-token", port);
  assert("allowlist: alice creates task → 201",      fa.status,              201);
  assert("allowlist: response has id",                !!(fa.body && fa.body.id), true);
  const allowedTaskId = fa.body && fa.body.id;

  // (f-b) Allowed principal accesses own task events → 200
  const fb = await httpRequest({
    hostname: "127.0.0.1", port, method: "GET",
    path:    `/agents/tasks/${allowedTaskId}/events`,
    headers: { Authorization: "Bearer valid-token" },
  });
  assert("allowlist: alice accesses own task → 200", fb.status, 200);

  // (f-c) Non-allowed principal (bob, id=43) on create → 403 identity_not_allowed
  const fc = await createTask("valid-token-b", port);
  assert("allowlist: bob create → 403",               fc.status,             403);
  assert("allowlist: bob create error = identity_not_allowed", fc.body && fc.body.error, "identity_not_allowed");

  // (f-d) Non-allowed principal on events → 403 identity_not_allowed
  const fd = await httpRequest({
    hostname: "127.0.0.1", port, method: "GET",
    path:    `/agents/tasks/${allowedTaskId}/events`,
    headers: { Authorization: "Bearer valid-token-b" },
  });
  assert("allowlist: bob events → 403",               fd.status,             403);
  assert("allowlist: bob events error = identity_not_allowed", fd.body && fd.body.error, "identity_not_allowed");

  // ── (f-e) WS upgrade allowlist gate ──────────────────────────────────────────
  console.log("\n── (f-e) WS upgrade allowlist gate ────────────────────────────────");

  // Non-allowlisted principal (bob, id=43) → rejected during HTTP upgrade (403)
  const fwsReject = await wsUpgradeRaw(port, "valid-token-b");
  assert("allowlist WS: bob upgrade → 403", fwsReject.status, 403);
  assert("allowlist WS: bob upgrade not upgraded", fwsReject.upgraded, false);

  // Allowlisted principal (alice, id=42) → handshake completes (101)
  const fwsAllow = await wsUpgradeRaw(port, "valid-token");
  assert("allowlist WS: alice upgrade → 101", fwsAllow.status, 101);
  assert("allowlist WS: alice upgrade upgraded", fwsAllow.upgraded, true);

  // ── (g) Empty allowlist regression: any authenticated principal passes ────────
  console.log("\n── (g) GITHUB_ALLOWED_USER_IDS= (empty): any authed user passes ────");
  stopShim();
  await startShim({ GITHUB_ALLOWED_USER_IDS: "" }, port);
  await waitReady(port);

  // (g-a) alice → 201
  const ga = await createTask("valid-token", port);
  assert("empty allowlist: alice passes → 201",       ga.status,             201);

  // (g-b) bob → 201
  const gb = await createTask("valid-token-b", port);
  assert("empty allowlist: bob passes → 201",         gb.status,             201);
}

// ── Main ──────────────────────────────────────────────────────────────────────
(async () => {
  try {
    console.log("[test-auth] Starting mock GitHub API server...");
    await startMockGithub();

    console.log("[test-auth] Starting shim (GITHUB_TOKEN_AUTH=1, stub mode)...");
    await startShim();
    await waitReady();
    console.log("[test-auth] Shim ready. Running base auth tests...");
    await runTests();

    console.log("[test-auth] Running allowlist tests...");
    await runAllowlistTests();
  } catch (err) {
    console.error(`[test-auth] FATAL: ${err.message}`);
    failed++;
  } finally {
    cleanup();
    console.log(`\n[test-auth] ──────────────────────────────────────────────────────`);
    console.log(`[test-auth] Results: ${passed} passed, ${failed} failed`);
    process.exit(failed > 0 ? 1 : 0);
  }
})();
