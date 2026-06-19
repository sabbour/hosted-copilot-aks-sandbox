# syntax=docker/dockerfile:1
#
# copilot-sandbox — GitHub Copilot developer sandbox image.
#
# Matches the tooling of the ACA GitHub Copilot Sandbox image (Ubuntu 26.04 LTS)
# plus the .NET 10 SDK and the CopilotSession HTTP wrapper around the Copilot SDK.
#
# This image is a Copilot *developer sandbox*: a full OCI dev environment used as
# the root filesystem for an isolated session pod (cf. Azure Container Apps
# Sandboxes — images act as full dev environments for AI agent workflows, not a
# bare runtime). It therefore ships multiple language runtimes and a dev
# toolchain in addition to the ASP.NET Core pod service.
#
# Supports linux/amd64 (KAS production) and linux/arm64 (local ARM64 dev).
# Docker Buildx sets TARGETARCH/TARGETPLATFORM automatically; no platform pin needed.
#
# ---- Build stage ----------------------------------------------------------
FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src

# Restore first so the layer caches on csproj changes only.
COPY CopilotSession/CopilotSession.csproj CopilotSession/
RUN dotnet restore CopilotSession/CopilotSession.csproj

# Copy the rest and publish a framework-dependent build.
COPY CopilotSession/ CopilotSession/
RUN dotnet publish CopilotSession/CopilotSession.csproj \
    -c Release \
    -o /app/publish \
    --no-restore \
    /p:UseAppHost=false

# ---- Runtime / sandbox stage ----------------------------------------------
# ubuntu:26.04 matches the ACA GitHub Copilot Sandbox image. Multi-arch;
# Buildx selects the correct variant automatically.
FROM ubuntu:26.04 AS runtime

# Passed in by Docker Buildx; used for any arch-specific download paths.
ARG TARGETARCH

ENV DEBIAN_FRONTEND=noninteractive

# Core dev toolchain: VCS, build tooling, and common CLI utilities.
# Python 3.14 is included in Ubuntu 26.04 by default — no explicit install needed.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates \
        build-essential \
        cmake \
        make \
        git \
        git-lfs \
        curl \
        wget \
        jq \
        unzip \
        zip \
        gnupg \
        apt-transport-https \
    && git lfs install --system \
    && rm -rf /var/lib/apt/lists/*

# GitHub CLI (gh)
RUN curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg \
        -o /usr/share/keyrings/githubcli-archive-keyring.gpg \
    && echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
        > /etc/apt/sources.list.d/github-cli.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends gh \
    && rm -rf /var/lib/apt/lists/*

# Node.js 24 (matches ACA copilot image) via NodeSource.
RUN curl -fsSL https://deb.nodesource.com/setup_24.x | bash - \
    && apt-get install -y --no-install-recommends nodejs \
    && rm -rf /var/lib/apt/lists/*

RUN npm install -g nodemon

# .NET 10 SDK via the Microsoft APT feed.
# NOTE: If ubuntu/26.04 is not yet available on packages.microsoft.com, fall back to:
#   RUN curl -fsSL https://dot.net/v1/dotnet-install.sh | bash -s -- --channel 10.0 --install-dir /usr/share/dotnet \
#       && ln -s /usr/share/dotnet/dotnet /usr/local/bin/dotnet
RUN curl -fsSL https://packages.microsoft.com/config/ubuntu/26.04/packages-microsoft-prod.deb \
        -o /tmp/packages-microsoft-prod.deb \
    && dpkg -i /tmp/packages-microsoft-prod.deb \
    && rm -f /tmp/packages-microsoft-prod.deb \
    && apt-get update \
    && apt-get install -y --no-install-recommends dotnet-sdk-10.0 \
    && rm -rf /var/lib/apt/lists/*

# Non-root user kept for local dev/testing. /workspace is world-writable for any uid.
RUN groupadd --gid 10001 sandbox \
    && useradd --uid 10001 --gid 10001 --create-home --shell /bin/bash sandbox \
    && mkdir -p /workspace /app \
    && chmod 777 /workspace

WORKDIR /workspace

COPY --from=build /app/publish /app

COPY scripts/copilot-init.sh /usr/local/bin/copilot-init.sh
RUN chmod +x /usr/local/bin/copilot-init.sh

# Kestrel binds 8080 on all interfaces; the shim reaches the pod on this port.
ENV ASPNETCORE_URLS=http://0.0.0.0:8080 \
    DOTNET_RUNNING_IN_CONTAINER=true \
    DOTNET_EnableDiagnostics=0 \
    DOTNET_CLI_TELEMETRY_OPTOUT=1

EXPOSE 8080

# No USER directive — container runs as root (uid 0) to match ADC sandbox behavior.
# For local dev/testing you can override with --user 10001:10001 or the sandbox user.

ENTRYPOINT ["/usr/local/bin/copilot-init.sh"]
