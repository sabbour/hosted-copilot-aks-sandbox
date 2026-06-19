# syntax=docker/dockerfile:1
#
# Multi-stage build for the CopilotSession pod service.
#
# Stage 1 (build): compiles and publishes on Linux using the .NET SDK image,
# so all PDB source paths are Linux paths and the GitHub.Copilot.SDK native
# binary (runtimes/linux-x64/native/copilot) is downloaded and marked
# executable by the SDK tooling — no chmod hack needed.
#
# Stage 2 (runtime): minimal aspnet:10.0 image, copies only the publish output.
#
# Usage (via scripts/aks/10-build-push-images.sh — no local dotnet publish needed):
#   az acr build --registry <ACR> --image copilot-session:<tag> \
#     --file copilot-sandbox/CopilotSession/Dockerfile \
#     copilot-sandbox/CopilotSession/
#
# NOTE on framework: the project targets net10.0, so this uses sdk:10.0 /
# aspnet:10.0. Keep these base tags in lockstep with the csproj TargetFramework.

# ── Stage 1: build ────────────────────────────────────────────────────────────
FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src

COPY CopilotSession.csproj ./
COPY . ./
RUN dotnet publish CopilotSession.csproj \
      --configuration Release \
      --runtime linux-x64 \
      --no-self-contained \
      --output /app/publish

# ── Stage 2: runtime ──────────────────────────────────────────────────────────
FROM mcr.microsoft.com/dotnet/aspnet:10.0 AS runtime
WORKDIR /app

COPY --from=build /app/publish ./

# Developer toolchain. The session pod runs under kata VM isolation
# (runtimeClassName=kata-vm-isolation) — a hardware-virtualized microVM that IS the
# security boundary — so the in-pod agent behaves like a full dev box and can clone,
# build, and install. This package set mirrors the devcontainers base-ubuntu image
# (ghcr.io/devcontainers/base-ubuntu) plus Python; Node.js is added separately
# below. The aspnet:10.0 base is Debian 13 "trixie". DEBIAN_FRONTEND is scoped to
# the install commands only (no persistent ENV).
RUN DEBIAN_FRONTEND=noninteractive apt-get update && \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
        git curl wget ca-certificates gnupg2 openssh-client jq zip unzip \
        nano vim less procps lsof locales sudo \
        build-essential \
        python3 python3-pip python3-venv && \
    rm -rf /var/lib/apt/lists/*

# Node.js via NodeSource → Node 24.x (Active LTS). This matches the Node version
# GitHub's own Copilot environment runs on (verified user-agent
# "copilot/1.0.64-0 (... v24.16.0)") and satisfies the CLI's hard floor of Node.js
# v24+. Debian trixie's distro Node is older, so pin the current LTS major here via
# NodeSource.
RUN curl -fsSL https://deb.nodesource.com/setup_24.x | bash - && \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends nodejs && \
    rm -rf /var/lib/apt/lists/*

# The GitHub.Copilot.SDK NuGet package bundles the native Copilot CLI binary at
# runtimes/linux-x64/native/copilot. NuGet extracts package contents as plain
# files and does not preserve Unix execute bits from the zip entry attributes, so
# restore the execute bit explicitly.
RUN chmod +x runtimes/linux-x64/native/copilot

# Writable working directory for the agent (repo clone, tool execution, builds). A
# writable emptyDir is mounted here at runtime; create it so the path exists even
# before the mount and on local runs. CopilotSessionService points the SDK/CLI cwd
# here while the .NET service keeps WORKDIR /app.
RUN mkdir -p /workspace

# The kata VM is the isolation boundary, so the in-pod agent runs as ROOT inside the
# VM (root-in-VM is contained by kata; it is not root on the host) to behave like a
# full dev box and clone/build/install without permission friction. HOME points at
# root's home so toolchain config (gh, npm, pip) and ASP.NET Core DataProtection
# have a writable scratch location (no secrets are persisted).
ENV HOME=/root

# Kestrel binds :8080 on all interfaces; the shim and router reach the pod here.
ENV ASPNETCORE_URLS=http://0.0.0.0:8080 \
    DOTNET_RUNNING_IN_CONTAINER=true \
    DOTNET_CLI_TELEMETRY_OPTOUT=1 \
    COPILOT_FORCE_STUB=1
# NOTE: CopilotSessionService.Bind() overrides _forceStub to false at runtime
# when actual GitHub credentials are delivered via /bind. The ENV above is
# intentional for warm-pod startup only — warm pools cannot receive spec.env
# (agent-sandbox rejects it), so pods must boot into offline stub mode and
# switch to SDK mode only after a successful bind.

EXPOSE 8080

ENTRYPOINT ["dotnet", "CopilotSession.dll"]
