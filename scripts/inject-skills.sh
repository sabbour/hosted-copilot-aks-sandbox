#!/usr/bin/env bash
set -euo pipefail

# inject-skills.sh — push local Copilot CLI skills + MCP config into a shim task
# Usage:
#   SHIM_URL=https://your-shim.example.com scripts/inject-skills.sh <TASK_ID>
#
# Reads from:
#   ~/.copilot/skills/    (personal skills)
#   .copilot/skills/      (project skills, relative to cwd)
#   ~/.mcp.json           (personal MCP config)
#   .mcp.json             (project MCP config, relative to cwd)

TASK_ID="${1:-}"
if [[ -z "$TASK_ID" ]]; then
  echo "Usage: SHIM_URL=<url> $0 <task-id>" >&2
  exit 1
fi

if ! command -v node >/dev/null 2>&1; then
  echo "node is required to build the injection payload" >&2
  exit 1
fi

if ! command -v curl >/dev/null 2>&1; then
  echo "curl is required to call the shim inject endpoint" >&2
  exit 1
fi

SHIM_URL="${SHIM_URL:-http://localhost:7777}"
TOKEN="${GITHUB_TOKEN:-}"
if [[ -z "$TOKEN" ]] && command -v gh >/dev/null 2>&1; then
  TOKEN="$(gh auth token 2>/dev/null || true)"
fi

PAYLOAD="$(
  TASK_ID="$TASK_ID" node -e '
const fs = require("fs");
const path = require("path");
const home = process.env.HOME || process.env.USERPROFILE || "";
const cwd = process.cwd();
const skillDirs = [
  home ? path.join(home, ".copilot", "skills") : "",
  path.join(cwd, ".copilot", "skills"),
].filter(Boolean);
const skills = [];
const seen = new Set();
for (const dir of skillDirs) {
  try {
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const skillFile = path.join(dir, entry.name, "SKILL.md");
      if (!fs.existsSync(skillFile) || seen.has(entry.name)) continue;
      skills.push({ name: entry.name, content: fs.readFileSync(skillFile, "utf8") });
      seen.add(entry.name);
    }
  } catch (err) {
    console.error(`warning: failed reading skills from ${dir}: ${err.message}`);
  }
}
let mcpConfig = null;
const mcpFiles = [
  home ? path.join(home, ".mcp.json") : "",
  path.join(cwd, ".mcp.json"),
].filter(Boolean);
for (const file of mcpFiles) {
  try {
    if (!fs.existsSync(file)) continue;
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (parsed && typeof parsed === "object") {
      const servers =
        parsed.servers && typeof parsed.servers === "object" && !Array.isArray(parsed.servers)
          ? parsed.servers
          : parsed;
      mcpConfig = { servers };
      break;
    }
  } catch (err) {
    console.error(`warning: failed reading MCP config from ${file}: ${err.message}`);
  }
}
process.stdout.write(JSON.stringify({ skills, mcp_config: mcpConfig }));
'
)"

SKILL_COUNT="$(
  PAYLOAD="$PAYLOAD" node -e "const p = JSON.parse(process.env.PAYLOAD); process.stdout.write(String(Array.isArray(p.skills) ? p.skills.length : 0));"
)"
MCP_COUNT="$(
  PAYLOAD="$PAYLOAD" node -e "const p = JSON.parse(process.env.PAYLOAD); const servers = p.mcp_config && p.mcp_config.servers ? p.mcp_config.servers : {}; process.stdout.write(String(Object.keys(servers).length));"
)"

echo "Injecting ${SKILL_COUNT} skills and ${MCP_COUNT} MCP servers into task ${TASK_ID} via ${SHIM_URL}"

CURL_ARGS=(
  --silent
  --show-error
  --fail
  -X POST
  "${SHIM_URL%/}/agents/tasks/${TASK_ID}/inject"
  -H "Content-Type: application/json"
  --data-binary "$PAYLOAD"
)

if [[ -n "$TOKEN" ]]; then
  CURL_ARGS+=(-H "Authorization: Bearer ${TOKEN}")
fi

curl "${CURL_ARGS[@]}"
echo
