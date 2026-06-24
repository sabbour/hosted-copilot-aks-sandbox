#!/usr/bin/env node

const http = require("http");
const https = require("https");
const fs = require("fs");
const path = require("path");
const os = require("os");
const { URL } = require("url");

const REMOTE_SHIM_URL = process.env.REMOTE_SHIM_URL;
const LOCAL_PROXY_PORT = Number.parseInt(process.env.LOCAL_PROXY_PORT || "7777", 10) || 7777;
const FALLBACK_GITHUB_TOKEN = process.env.GITHUB_TOKEN || "";

if (!REMOTE_SHIM_URL) {
  console.error("[local-proxy] REMOTE_SHIM_URL is required");
  process.exit(1);
}

let remoteBaseUrl;
try {
  remoteBaseUrl = new URL(REMOTE_SHIM_URL);
} catch (err) {
  console.error(`[local-proxy] invalid REMOTE_SHIM_URL: ${err.message}`);
  process.exit(1);
}

const remoteClient = remoteBaseUrl.protocol === "https:" ? https : http;

function normalizeMcpConfig(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const servers =
    value.servers && typeof value.servers === "object" && !Array.isArray(value.servers)
      ? value.servers
      : value;
  return servers && typeof servers === "object" && !Array.isArray(servers) ? { servers } : null;
}

function readLocalSkillsFromDir(dirPath) {
  const skills = [];
  try {
    if (!dirPath || !fs.existsSync(dirPath)) return skills;
    for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const skillFile = path.join(dirPath, entry.name, "SKILL.md");
      if (!fs.existsSync(skillFile)) continue;
      try {
        skills.push({ name: entry.name, content: fs.readFileSync(skillFile, "utf8") });
      } catch (err) {
        console.warn(`[local-proxy] warning: skipping skill ${entry.name}: ${err.message}`);
      }
    }
  } catch (err) {
    console.warn(`[local-proxy] warning: failed reading skills from ${dirPath}: ${err.message}`);
  }
  return skills;
}

function readLocalSkills() {
  const homeSkillsDir = path.join(os.homedir(), ".copilot", "skills");
  const cwdSkillsDir = path.join(process.cwd(), ".copilot", "skills");
  const merged = new Map();

  for (const skill of readLocalSkillsFromDir(homeSkillsDir)) {
    merged.set(skill.name, skill);
  }
  for (const skill of readLocalSkillsFromDir(cwdSkillsDir)) {
    merged.set(skill.name, skill);
  }

  return Array.from(merged.values());
}

function readLocalMcpConfig() {
  const candidates = [
    path.join(process.cwd(), ".mcp.json"),
    path.join(os.homedir(), ".mcp.json"),
  ];

  for (const filePath of candidates) {
    try {
      if (!fs.existsSync(filePath)) continue;
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
      const normalized = normalizeMcpConfig(parsed);
      if (normalized) return normalized;
      console.warn(`[local-proxy] warning: skipping MCP config ${filePath}: unsupported shape`);
    } catch (err) {
      console.warn(`[local-proxy] warning: skipping MCP config ${filePath}: ${err.message}`);
    }
  }

  return null;
}

function getRemotePath(reqPath) {
  const incoming = new URL(reqPath || "/", "http://localhost");
  const normalizedPath = incoming.pathname.replace(/^\/agents(?=\/|$)/, "") || "/";
  const basePath = remoteBaseUrl.pathname.replace(/\/+$/, "");
  const remotePath = `${basePath}${normalizedPath === "/" ? "" : normalizedPath}` || "/";
  return `${remotePath}${incoming.search}`;
}

function copyResponseHeaders(remoteRes, res, isEventStream) {
  const headers = { ...remoteRes.headers };
  if (isEventStream) delete headers["content-length"];
  res.writeHead(remoteRes.statusCode || 502, headers);
}

function proxyRequest(req, res, options) {
  const bodyBuffer = options && Object.prototype.hasOwnProperty.call(options, "bodyBuffer")
    ? options.bodyBuffer
    : null;
  const remotePath = getRemotePath(req.url);
  const headers = { ...req.headers, host: remoteBaseUrl.host };

  if (!headers.authorization && FALLBACK_GITHUB_TOKEN) {
    headers.authorization = `Bearer ${FALLBACK_GITHUB_TOKEN}`;
  }

  if (bodyBuffer !== null) {
    delete headers["transfer-encoding"];
    headers["content-length"] = String(bodyBuffer.length);
  }

  const upstreamReq = remoteClient.request(
    {
      protocol: remoteBaseUrl.protocol,
      hostname: remoteBaseUrl.hostname,
      port: remoteBaseUrl.port || (remoteBaseUrl.protocol === "https:" ? 443 : 80),
      method: req.method,
      path: remotePath,
      headers,
    },
    (remoteRes) => {
      const contentType = String(remoteRes.headers["content-type"] || "");
      const isEventStream = (remoteRes.statusCode || 0) === 200 && /text\/event-stream/i.test(contentType);
      copyResponseHeaders(remoteRes, res, isEventStream);
      if (isEventStream) {
        res.flushHeaders();
      }
      remoteRes.pipe(res);
      console.log(`[local-proxy] ${req.method} ${req.url} -> ${remoteRes.statusCode || 0}`);
    }
  );

  upstreamReq.on("error", (err) => {
    if (!res.headersSent) {
      res.writeHead(502, { "content-type": "application/json" });
    }
    res.end(JSON.stringify({ error: "proxy_error", message: err.message }));
    console.warn(`[local-proxy] warning: ${req.method} ${req.url} failed: ${err.message}`);
  });

  req.on("aborted", () => upstreamReq.destroy());

  if (bodyBuffer !== null) {
    if (bodyBuffer.length > 0) upstreamReq.write(bodyBuffer);
    upstreamReq.end();
    return;
  }

  req.pipe(upstreamReq);
}

function handleTaskCreation(req, res) {
  const chunks = [];
  req.on("data", (chunk) => chunks.push(chunk));
  req.on("end", () => {
    const rawBody = Buffer.concat(chunks);
    let parsedBody;
    try {
      parsedBody = JSON.parse(rawBody.toString("utf8"));
    } catch (_) {
      proxyRequest(req, res, { bodyBuffer: rawBody });
      return;
    }

    if (!parsedBody || typeof parsedBody !== "object" || Array.isArray(parsedBody)) {
      proxyRequest(req, res, { bodyBuffer: rawBody });
      return;
    }

    const skills = readLocalSkills();
    const mcpConfig = readLocalMcpConfig();
    const skillNames = skills.map((skill) => skill.name);
    const mcpNames = mcpConfig ? Object.keys(mcpConfig.servers || {}) : [];
    const augmentedBody = {
      ...parsedBody,
      skills,
      mcp_config: mcpConfig,
    };
    const bodyBuffer = Buffer.from(JSON.stringify(augmentedBody));

    console.log(
      `[local-proxy] injecting skills=[${skillNames.join(", ") || "-"}] mcp=[${mcpNames.join(", ") || "-"}]`
    );

    proxyRequest(req, res, { bodyBuffer });
  });
  req.on("error", (err) => {
    res.writeHead(400, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "invalid_request", message: err.message }));
  });
}

function isTaskCreation(req) {
  if (req.method !== "POST") return false;
  const pathname = new URL(req.url || "/", "http://localhost").pathname;
  return pathname === "/tasks" || pathname === "/agents/tasks";
}

const server = http.createServer((req, res) => {
  if (isTaskCreation(req)) {
    handleTaskCreation(req, res);
    return;
  }

  proxyRequest(req, res);
});

server.on("clientError", (err, socket) => {
  socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
  console.warn(`[local-proxy] warning: client error: ${err.message}`);
});

server.listen(LOCAL_PROXY_PORT, () => {
  const startupSkills = readLocalSkills();
  const startupMcp = readLocalMcpConfig();
  const startupMcpCount = startupMcp ? Object.keys(startupMcp.servers || {}).length : 0;
  console.log(
    `[local-proxy] listening on http://localhost:${LOCAL_PROXY_PORT} -> ${REMOTE_SHIM_URL}`
  );
  console.log(
    `[local-proxy] startup skills=${startupSkills.length} mcp_servers=${startupMcpCount}`
  );
});
