#!/bin/bash
# copilot-init.sh — Mirrors the startup script used by the ACA GitHub Copilot
# Sandbox image. Configures git credentials, authenticates gh CLI, optionally
# clones the project repo, then hands control to the .NET pod service.
#
# Production (ADC-parity): runs as root (uid 0) — set by pod securityContext runAsUser: 0.
# Local dev: may run as sandbox (uid 10001) via --user override or default image behavior.
set -e

echo "copilot-init: Configuring environment..."

# Configure git user identity if provided
if [ -n "$COPILOT_GIT_USER_NAME" ]; then
    echo "copilot-init: Configuring git user.name..."
    git config --global user.name "$COPILOT_GIT_USER_NAME"
fi

if [ -n "$COPILOT_GIT_USER_EMAIL" ]; then
    echo "copilot-init: Configuring git user.email..."
    git config --global user.email "$COPILOT_GIT_USER_EMAIL"
fi

# Configure git to use COPILOT_GITHUB_TOKEN for GitHub authentication
if [ -n "$COPILOT_GITHUB_TOKEN" ]; then
    echo "copilot-init: Configuring git authentication for GitHub..."
    git config --global url."https://oauth2:${COPILOT_GITHUB_TOKEN}@github.com/".insteadOf "https://github.com/"

    # Also configure gh CLI
    echo "$COPILOT_GITHUB_TOKEN" | gh auth login --with-token 2>/dev/null || true
fi

# Clone project repo if GIT_CLONE_URL is provided
if [ -n "$GIT_CLONE_URL" ]; then
    CLONE_DIR="/${GIT_REPO_NAME:-project}"
    echo "copilot-init: Cloning ${GIT_CLONE_URL} into ${CLONE_DIR}..."
    git clone "$GIT_CLONE_URL" "$CLONE_DIR" 2>&1 || echo "WARNING: git clone failed"
fi

echo "copilot-init: Configuration complete. Starting pod service..."

# Hand control to the .NET pod service
exec dotnet /app/CopilotSession.dll "$@"
