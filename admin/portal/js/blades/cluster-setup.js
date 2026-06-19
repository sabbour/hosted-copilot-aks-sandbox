(function () {

function renderClusterSetup() {
    var content = document.getElementById('portalContent');
    if (!content) return;

    content.innerHTML = BladeShell({
        title: 'Cluster Setup',
        subtitle: 'Component enablement status and installation guide for this AKS cluster.',
        commandBar:
            '<button class="cmd-btn" onclick="renderClusterSetup()">' + cmdIcon('refresh') + ' Refresh</button>' +
            '<button class="cmd-btn" onclick="_showInstallPanel()">' + cmdIcon('add') + ' Install Components</button>',
        content: '<div style="padding:20px;color:var(--color-text-secondary);">Checking cluster status…</div>'
    });

    _loadClusterStatus();
}

// ── Status loader ──────────────────────────────────────────────────────────────

function _loadClusterStatus() {
    fetch('/api/cluster/status')
        .then(function (r) { return r.ok ? r.json() : Promise.reject('HTTP ' + r.status); })
        .then(function (data) { _renderStatus(data); })
        .catch(function (err) {
            _renderError(String(err));
        });
}

function _renderError(msg) {
    var content = document.getElementById('portalContent');
    if (!content) return;
    content.innerHTML = BladeShell({
        title: 'Cluster Setup',
        subtitle: 'Component enablement status and installation guide for this AKS cluster.',
        commandBar:
            '<button class="cmd-btn" onclick="renderClusterSetup()">' + cmdIcon('refresh') + ' Refresh</button>' +
            '<button class="cmd-btn" onclick="_showInstallPanel()">' + cmdIcon('add') + ' Install Components</button>',
        content:
            '<div style="padding:20px;">' +
            '<div style="background:#fdf6f6;border:1px solid #e8a0a0;border-radius:4px;padding:16px;color:#a4262c;font-size:13px;">' +
            '<strong>Unable to load cluster status</strong><br>' + escapeHtml(msg) +
            '<br><br><button class="cmd-btn" onclick="renderClusterSetup()">Retry</button>' +
            '</div></div>'
    });
}

function _renderStatus(data) {
    var content = document.getElementById('portalContent');
    if (!content) return;

    var ns = data.namespace || 'copilot-sandbox';
    var wp = data.warmPool || {};
    var comps = data.components || [];

    var allOk = comps.every(function (c) { return c.status === 'ok'; });
    var hasError = comps.some(function (c) { return c.status === 'error'; });

    var overallStatus = allOk ? 'ok' : (hasError ? 'error' : 'warning');
    var overallLabel  = allOk ? 'All components enabled' : (hasError ? 'Action required' : 'Partially enabled');
    var overallColor  = allOk ? '#107c10' : (hasError ? '#a4262c' : '#ff8c00');

    var html =
        '<div style="max-width:920px;display:flex;flex-direction:column;gap:20px;padding:20px;">' +

        // ── Cluster overview card ────────────────────────────────────────────
        '<div style="background:#fff;border:1px solid #edebe9;border-radius:4px;padding:20px;box-shadow:0 1.6px 3.6px rgba(0,0,0,.1);">' +
        '<div style="display:flex;align-items:center;gap:12px;margin-bottom:16px;">' +
        '<div style="width:40px;height:40px;background:#0078D4;border-radius:4px;display:flex;align-items:center;justify-content:center;">' +
        azIcon(ICONS.pool, 'icon-md', 'cluster') + '</div>' +
        '<div><div style="font-size:16px;font-weight:600;">copilot-sandbox-aks</div>' +
        '<div style="font-size:12px;color:#605e5c;">AKS Cluster · West US 2 · copilot-sandbox-rg</div></div>' +
        '<div style="margin-left:auto;display:flex;align-items:center;gap:6px;">' +
        '<span style="width:8px;height:8px;border-radius:50%;background:' + overallColor + ';display:inline-block;"></span>' +
        '<span style="font-size:13px;color:' + overallColor + ';font-weight:500;">' + escapeHtml(overallLabel) + '</span>' +
        '</div></div>' +

        '<div style="display:grid;grid-template-columns:repeat(4,1fr);gap:12px;">' +
        _statCard('Namespace', ns) +
        _statCard('Active Sessions', String(data.activeSessions || 0)) +
        _statCard('Active Claims', String(data.activeClaims || 0)) +
        _statCard('Warm Pool', wp.ready + '/' + wp.desired + ' ready') +
        '</div></div>' +

        // ── Component status grid ────────────────────────────────────────────
        '<div style="background:#fff;border:1px solid #edebe9;border-radius:4px;padding:20px;box-shadow:0 1.6px 3.6px rgba(0,0,0,.1);">' +
        '<div style="font-size:14px;font-weight:600;margin-bottom:14px;">Component Status</div>' +
        '<div style="display:flex;flex-direction:column;gap:0;">' +
        comps.map(_componentRow).join('') +
        '</div></div>' +

        // ── Warm pool detail ─────────────────────────────────────────────────
        '<div style="background:#fff;border:1px solid #edebe9;border-radius:4px;padding:20px;box-shadow:0 1.6px 3.6px rgba(0,0,0,.1);">' +
        '<div style="font-size:14px;font-weight:600;margin-bottom:14px;">Warm Pool · ' + escapeHtml(wp.name || 'default') + '</div>' +
        '<div style="display:grid;grid-template-columns:repeat(4,1fr);gap:12px;">' +
        _statCard('Desired', String(wp.desired || 0)) +
        _statCard('Ready', String(wp.ready || 0), wp.ready >= wp.desired ? '#107c10' : '#ff8c00') +
        _statCard('Total Sandboxes', String(wp.total || 0)) +
        _statCard('Claimed', String(wp.claimed || 0)) +
        '</div></div>' +

        '</div>';

    var missingComponents = comps
        .filter(function (c) { return c.status !== 'ok' && (c.id === 'sandbox-template' || c.id === 'warmpool'); })
        .map(function (c) { return c.id; });
    var installBtnHtml = '<button class="cmd-btn" onclick="_showInstallPanel(' + JSON.stringify(missingComponents) + ')">' + cmdIcon('add') + ' Install Components</button>';

    content.innerHTML = BladeShell({
        title: 'Cluster Setup',
        subtitle: 'Component enablement status and installation guide for this AKS cluster.',
        commandBar:
            '<button class="cmd-btn" onclick="renderClusterSetup()">' + cmdIcon('refresh') + ' Refresh</button>' +
            installBtnHtml,
        content: html
    });
}

function _statCard(label, value, valueColor) {
    return '<div style="background:#faf9f8;border:1px solid #edebe9;border-radius:4px;padding:12px;">' +
        '<div style="font-size:11px;color:#605e5c;text-transform:uppercase;letter-spacing:.5px;margin-bottom:4px;">' + escapeHtml(label) + '</div>' +
        '<div style="font-size:20px;font-weight:600;color:' + (valueColor || '#323130') + ';">' + escapeHtml(value) + '</div>' +
        '</div>';
}

function _componentRow(comp) {
    var statusIcon, statusColor, bgColor;
    switch (comp.status) {
        case 'ok':      statusIcon = '✓'; statusColor = '#107c10'; bgColor = '#f1faf1'; break;
        case 'error':   statusIcon = '✗'; statusColor = '#a4262c'; bgColor = '#fdf6f6'; break;
        case 'warning': statusIcon = '⚠'; statusColor = '#ff8c00'; bgColor = '#fff8f0'; break;
        case 'missing': statusIcon = '–'; statusColor = '#605e5c'; bgColor = '#faf9f8'; break;
        default:        statusIcon = '?'; statusColor = '#605e5c'; bgColor = '#faf9f8';
    }
    return '<div style="display:flex;align-items:center;gap:12px;padding:10px 12px;border-radius:2px;background:' + bgColor + ';margin-bottom:4px;">' +
        '<div style="width:24px;height:24px;border-radius:50%;background:' + statusColor + ';color:#fff;display:flex;align-items:center;justify-content:center;font-size:13px;font-weight:700;flex-shrink:0;">' + statusIcon + '</div>' +
        '<div style="flex:1;min-width:0;">' +
        '<div style="font-size:13px;font-weight:600;color:#323130;">' + escapeHtml(comp.label || comp.name) + '</div>' +
        '<div style="font-size:12px;color:#605e5c;margin-top:1px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + escapeHtml(comp.detail || '') + '</div>' +
        '</div>' +
        '<div style="flex-shrink:0;">' +
        getStatusBadgeHtml(
            comp.status === 'ok' ? 'running' : comp.status === 'error' ? 'error' : comp.status === 'warning' ? 'updating' : 'n/a',
            comp.status === 'ok' ? 'Enabled' : comp.status === 'error' ? 'Not Installed' : comp.status === 'warning' ? 'Degraded' : 'Missing') +
        '</div>' +
        '</div>';
}

// ── Install panel ──────────────────────────────────────────────────────────────

// Components the shim can install directly via k8s API (RBAC allows create/update)
var _INSTALLABLE = {
    'sandbox-template': {
        label: 'SandboxTemplate',
        desc:  'Session pod blueprint (copilot-session). Required by the warm pool.',
        apiKey: 'sandbox-template',
    },
    'sandbox-warmpool': {
        label: 'SandboxWarmPool',
        desc:  'Pre-warmed pod pool (replicas=2). Keeps sessions instant.',
        apiKey: 'warmpool',
    },
};

// Components that are status-only (cluster-admin infra — visible in the grid, no portal install action)
var _STATUS_ONLY = {
    'sandbox-router': {
        label:  'Sandbox Router',
        desc:   'Envoy-based HTTP router that directs traffic to sandbox pods. Requires cluster-admin.',
        icon:   ICONS.gateway,
        apiKey: 'sandbox-router',
    },
};

// Components that need cluster-admin (shown as manual steps only)
var _MANUAL_STEPS = [
    {
        title: 'Agent Sandbox CRDs + Controller',
        reason: 'Requires cluster-admin — install once via the setup script.',
        commands: [
            'export ACR_NAME=copilotsbxsab0618 IMAGE_TAG=aks1',
            'bash scripts/aks/05-install-agent-sandbox.sh',
        ],
    },
    {
        title: 'Sandbox Router',
        reason: 'Deploys to the sandbox-router namespace — requires cluster-admin.',
        commands: [
            'envsubst \'${ACR_LOGIN_SERVER} ${IMAGE_TAG}\' < k8s/aks/sandbox-router.yaml | kubectl apply -f -',
        ],
    },
];

window._showInstallPanel = function (missingComponents) {
    var installable = Object.keys(_INSTALLABLE).filter(function (k) {
        return !missingComponents || missingComponents.indexOf(k) !== -1;
    });

    var installRows = installable.map(function (key) {
        var info = _INSTALLABLE[key];
        return '<div id="install-row-' + key + '" style="background:#faf9f8;border:1px solid #edebe9;border-radius:4px;padding:14px 16px;margin-bottom:8px;">' +
            '<div style="display:flex;align-items:center;gap:10px;">' +
            '<div style="flex:1;">' +
            '<div style="font-size:13px;font-weight:600;">' + escapeHtml(info.label) + '</div>' +
            '<div style="font-size:12px;color:#605e5c;margin-top:2px;">' + escapeHtml(info.desc) + '</div>' +
            '</div>' +
            '<button class="cmd-btn cmd-btn-primary" id="install-btn-' + key + '" onclick="_installComponent(\'' + key + '\')">' + cmdIcon('add') + ' Install</button>' +
            '</div>' +
            '<div id="install-result-' + key + '" style="margin-top:8px;font-size:12px;"></div>' +
            '</div>';
    }).join('');

    var manualHtml = _MANUAL_STEPS.map(function (step) {
        return '<div style="background:#faf9f8;border:1px solid #edebe9;border-radius:4px;padding:14px 16px;margin-bottom:8px;">' +
            '<div style="font-size:13px;font-weight:600;margin-bottom:2px;">' + escapeHtml(step.title) + '</div>' +
            '<div style="font-size:12px;color:#797775;margin-bottom:8px;">' + cmdIcon('info') + ' ' + escapeHtml(step.reason) + '</div>' +
            step.commands.map(function (cmd) {
                return '<div style="position:relative;margin-bottom:4px;">' +
                    '<pre style="background:#1e1e1e;color:#d4d4d4;padding:8px 56px 8px 10px;border-radius:2px;font-size:11px;margin:0;overflow-x:auto;white-space:pre-wrap;word-break:break-all;">' + escapeHtml(cmd) + '</pre>' +
                    '<button class="cmd-btn" style="position:absolute;top:3px;right:3px;font-size:10px;padding:2px 6px;" onclick="copyToClipboard(' + JSON.stringify(cmd) + ')">' + cmdIcon('copy') + '</button>' +
                    '</div>';
            }).join('') +
            '</div>';
    }).join('');

    openPanel(function (container) {
        container.innerHTML =
            '<div style="padding:16px 20px;font-size:15px;font-weight:600;border-bottom:1px solid #edebe9;">Install Components</div>' +
            '<div style="padding:16px 20px;overflow-y:auto;">' +
            (installRows
                ? '<div style="font-size:12px;font-weight:600;color:#323130;margin-bottom:8px;text-transform:uppercase;letter-spacing:.5px;">Applied by portal (via Kubernetes API)</div>' + installRows
                : '<div style="font-size:13px;color:#107c10;margin-bottom:16px;">✓ All installable components are already present.</div>') +
            '<div style="font-size:12px;font-weight:600;color:#323130;margin-top:16px;margin-bottom:8px;text-transform:uppercase;letter-spacing:.5px;">Requires cluster-admin (run locally)</div>' +
            manualHtml +
            '</div>';
    });
};

window._installComponent = function (key) {
    var btn    = document.getElementById('install-btn-' + key);
    var result = document.getElementById('install-result-' + key);
    if (!btn || !result) return;

    // Step 1: preview — fetch the manifest
    btn.disabled = true;
    result.innerHTML = '<span style="color:#605e5c;">Fetching manifest…</span>';

    fetch('/api/cluster/install', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ component: _INSTALLABLE[key].apiKey, confirm: false }),
    })
    .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then(function (data) {
        var opLabel = data.operation === 'update' ? 'update (already exists)' : 'create';
        var yamlSnippet = JSON.stringify(data.manifest, null, 2);

        // Show inline confirm area
        result.innerHTML =
            '<div style="border:1px solid #c8c6c4;border-radius:4px;overflow:hidden;margin-top:4px;">' +
            '<div style="background:#fff4ce;border-bottom:1px solid #f0e0a0;padding:8px 12px;font-size:12px;">' +
            'This will <strong>' + escapeHtml(opLabel) + '</strong> the following resource. Review and confirm:' +
            '</div>' +
            '<pre style="background:#1e1e1e;color:#d4d4d4;padding:12px;margin:0;font-size:11px;overflow-x:auto;max-height:260px;overflow-y:auto;">' +
            escapeHtml(yamlSnippet) + '</pre>' +
            '<div style="padding:8px 12px;display:flex;gap:8px;background:#faf9f8;border-top:1px solid #edebe9;">' +
            '<button class="cmd-btn cmd-btn-primary" onclick="_confirmInstall(\'' + key + '\')">' + cmdIcon('checkmark') + ' Confirm &amp; Apply</button>' +
            '<button class="cmd-btn" onclick="_cancelInstall(\'' + key + '\')">' + cmdIcon('cancel') + ' Cancel</button>' +
            '</div></div>';
    })
    .catch(function (e) {
        result.innerHTML = '<span style="color:#a4262c;">Preview failed: ' + escapeHtml(e.message) + '</span>';
        if (btn) btn.disabled = false;
    });
};

window._cancelInstall = function (key) {
    var btn    = document.getElementById('install-btn-' + key);
    var result = document.getElementById('install-result-' + key);
    if (result) result.innerHTML = '';
    if (btn) btn.disabled = false;
};

window._confirmInstall = function (key) {
    var result = document.getElementById('install-result-' + key);
    if (result) result.innerHTML = '<span style="color:#605e5c;">Applying…</span>';

    fetch('/api/cluster/install', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ component: _INSTALLABLE[key].apiKey, confirm: true }),
    })
    .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then(function (data) {
        if (result) result.innerHTML =
            '<div style="color:#107c10;font-weight:600;">' + cmdIcon('success') + ' ' +
            escapeHtml(_INSTALLABLE[key].label) + ' ' + escapeHtml(data.operation) + ' successfully.</div>';
        // Refresh cluster status after a short delay
        setTimeout(function () {
            var overlay = document.getElementById('panelOverlay');
            if (overlay) overlay.style.display = 'none';
            renderClusterSetup();
        }, 1500);
    })
    .catch(function (e) {
        if (result) result.innerHTML = '<span style="color:#a4262c;">Apply failed: ' + escapeHtml(e.message) + '</span>';
        var btn = document.getElementById('install-btn-' + key);
        if (btn) btn.disabled = false;
    });
};

window.renderClusterSetup = renderClusterSetup;
registerBlade('cluster-setup', renderClusterSetup);
})();
