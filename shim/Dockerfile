FROM node:lts-slim

# Install GitHub CLI (used by session.model.list to fetch available models).
RUN apt-get update && \
    apt-get install -y --no-install-recommends curl gpg && \
    curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg \
      | dd of=/usr/share/keyrings/githubcli-archive-keyring.gpg && \
    chmod go+r /usr/share/keyrings/githubcli-archive-keyring.gpg && \
    echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
      > /etc/apt/sources.list.d/github-cli.list && \
    apt-get update && \
    apt-get install -y --no-install-recommends gh && \
    rm -rf /var/lib/apt/lists/*

# Run as non-root user (uid 1001) for security hardening.
RUN groupadd --gid 1001 shim && \
    useradd --uid 1001 --gid 1001 --no-create-home --shell /bin/false shim

WORKDIR /app

COPY server.js ./

RUN chown -R shim:shim /app
USER 1001

EXPOSE 7777

CMD ["node", "server.js"]
