(function() {

var _mcUrl = '';

function renderCloudShell() {
    var content = document.getElementById('portalContent');
    if (!content) return;

    var hostname = window.location.hostname;
    var copilotDomain = hostname.replace('sandbox-manager.', 'copilot.');
    _mcUrl = 'https://' + copilotDomain + '/agents';

    content.innerHTML = BladeShell({
        title: 'Cloud Shell',
        subtitle: 'Launch Azure Cloud Shell pre-configured to connect to this Copilot sandbox.',
        commandBar: '<button class="cmd-btn" onclick="renderCloudShell()">' + cmdIcon('refresh') + ' Refresh</button>',
        content: buildContent()
    });

    loadSessions();
}

function buildContent() {
    var mcUrl = _mcUrl;

    // Install the Copilot CLI itself (not the gh extension — gh copilot doesn't support --cloud).
    // The standalone copilot CLI supports --cloud --experimental.
    var installLine = 'npm install -g @github/copilot-cli 2>/dev/null || npm install -g @githubnext/github-copilot-cli 2>/dev/null || true';

    var cmdLines = [
        '# Install the Copilot CLI (supports --cloud)',
        'npm install -g @github/copilot-cli 2>/dev/null || npm install -g @githubnext/github-copilot-cli 2>/dev/null || true',
        '',
        '# Authenticate with GitHub (skipped if already signed in)',
        'gh auth status &>/dev/null || gh auth login',
        '',
        '# Point at this sandbox and launch',
        'export COPILOT_MC_BASE_URL=' + mcUrl,
        'copilot --cloud --experimental',
    ];
    var script = [
        installLine,
        'gh auth status &>/dev/null || gh auth login',
        'export COPILOT_MC_BASE_URL=' + mcUrl,
        'copilot --cloud --experimental'
    ].join(' && ');

    return '<div style="max-width:880px;display:flex;flex-direction:column;gap:24px;">' +

        // Launch card
        '<div style="background:#fff;border:1px solid #edebe9;border-radius:4px;padding:20px;box-shadow:0 1.6px 3.6px rgba(0,0,0,.1);">' +
        '<div style="font-size:14px;font-weight:600;color:#323130;margin-bottom:4px;">Azure Cloud Shell</div>' +
        '<div style="font-size:13px;color:#605e5c;margin-bottom:16px;">Opens Azure Cloud Shell in a new tab. The commands below are automatically copied to your clipboard — paste them in the terminal with <kbd style="background:#f3f2f1;border:1px solid #c8c6c4;border-radius:2px;padding:1px 4px;font-size:11px;">Ctrl+Shift+V</kbd> and press Enter.</div>' +

        // COPILOT_MC_BASE_URL row
        '<div style="margin-bottom:12px;">' +
        '<div style="font-size:11px;font-weight:600;color:#605e5c;margin-bottom:4px;text-transform:uppercase;letter-spacing:.5px;">COPILOT_MC_BASE_URL</div>' +
        '<div style="position:relative;">' +
        '<pre style="background:#f3f2f1;color:#323130;padding:8px 80px 8px 12px;border-radius:2px;font-family:Consolas,monospace;font-size:12px;margin:0;border:1px solid #edebe9;">' + escapeHtml(mcUrl) + '</pre>' +
        '<button class="cmd-btn" style="position:absolute;top:50%;right:4px;transform:translateY(-50%);font-size:11px;" onclick="copyToClipboard(' + JSON.stringify(mcUrl) + ')">' + cmdIcon('copy') + ' Copy</button>' +
        '</div></div>' +

        // Commands block
        '<div style="margin-bottom:16px;">' +
        '<div style="font-size:11px;font-weight:600;color:#605e5c;margin-bottom:4px;text-transform:uppercase;letter-spacing:.5px;">Commands</div>' +
        '<div style="position:relative;">' +
        '<pre id="cloudShellScript" style="background:#1e1e1e;color:#d4d4d4;padding:14px 80px 14px 16px;border-radius:2px;font-family:Consolas,monospace;font-size:12px;margin:0;overflow-x:auto;white-space:pre;">' + escapeHtml(cmdLines.join('\n')) + '</pre>' +
        '<button class="cmd-btn" style="position:absolute;top:8px;right:4px;font-size:11px;" onclick="copyToClipboard(' + JSON.stringify(script) + ')">' + cmdIcon('copy') + ' Copy</button>' +
        '</div></div>' +

        // Launch button
        '<div id="cloudShellLauncher" style="display:flex;align-items:center;gap:12px;">' +
        '<button class="cmd-btn cmd-btn-primary" onclick="launchCloudShell()" style="display:inline-flex;align-items:center;gap:6px;padding:8px 16px;">&#x1F5A5; Launch Cloud Shell</button>' +
        '<span id="cloudShellLaunchNote" style="font-size:12px;color:#a19f9d;">Commands will be copied to clipboard when you click Launch.</span>' +
        '</div>' +

        '</div>' +

        // Session Logs
        '<div style="background:#fff;border:1px solid #edebe9;border-radius:4px;padding:20px;box-shadow:0 1.6px 3.6px rgba(0,0,0,.1);">' +
        sectionHeader('Session Logs') +
        '<div style="display:flex;align-items:center;gap:8px;margin-bottom:12px;">' +
        '<label for="sessionPicker" style="font-size:13px;color:#323130;">Session:</label>' +
        '<select id="sessionPicker" style="font-size:13px;padding:4px 8px;border:1px solid #8a8886;border-radius:2px;background:#fff;min-width:220px;" onchange="onSessionPicked(this.value)">' +
        '<option value="">Loading sessions…</option>' +
        '</select>' +
        '<button class="cmd-btn" onclick="refreshSessionLogs()">' + cmdIcon('refresh') + ' Refresh</button>' +
        '</div>' +
        '<div id="sessionLogsArea"><pre style="background:#1e1e1e;color:#a19f9d;padding:12px 16px;border-radius:2px;font-family:Consolas,monospace;font-size:12px;margin:0;max-height:400px;overflow:auto;">Select a session to view logs.</pre></div>' +
        '</div>' +

        '</div>';
}

function sectionHeader(title) {
    return '<div style="font-size:14px;font-weight:600;color:#323130;margin-bottom:8px;">' + escapeHtml(title) + '</div>';
}

function launchCloudShell() {
    var installLine = '(gh extension install github/gh-copilot 2>/dev/null || gh extension upgrade github/gh-copilot)';
    var script = [
        installLine,
        'gh auth status &>/dev/null || gh auth login',
        'export COPILOT_MC_BASE_URL=' + _mcUrl,
        'gh copilot --cloud --experimental'
    ].join(' && ');

    // Copy commands to clipboard first so user can paste immediately on Cloud Shell open
    if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(script).catch(function() {});
    } else {
        try {
            var ta = document.createElement('textarea');
            ta.value = script;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            document.body.removeChild(ta);
        } catch(e) {}
    }

    var note = document.getElementById('cloudShellLaunchNote');
    if (note) {
        note.style.color = '#107c10';
        note.textContent = '✓ Commands copied to clipboard! Paste with Ctrl+Shift+V in the terminal, then press Enter.';
        setTimeout(function() {
            note.style.color = '#a19f9d';
            note.textContent = 'Commands will be copied to clipboard when you click Launch.';
        }, 8000);
    }

    window.open('https://shell.azure.com/bash', '_blank');
}

function closeCloudShell() {
    var launcher = document.getElementById('cloudShellLauncher');
    var frame = document.getElementById('cloudShellFrame');
    if (launcher) launcher.style.display = 'block';
    if (frame) { frame.style.display = 'none'; frame.innerHTML = ''; }
}

function loadSessions() {
    fetch('/api/sessions')
        .then(function(r) { return r.ok ? r.json() : Promise.reject(r.status); })
        .then(function(data) { populateSessionPicker(data.sessions || []); })
        .catch(function() { populateSessionPicker([]); });
}

function populateSessionPicker(sessions) {
    var picker = document.getElementById('sessionPicker');
    if (!picker) return;
    if (!sessions || sessions.length === 0) {
        picker.innerHTML = '<option value="">No sessions found</option>';
        return;
    }
    picker.innerHTML = '<option value="">— Select a session —</option>' +
        sessions.map(function(s) {
            var taskId = s.taskId || s.id || '';
            var label = taskId + (s.status ? '  [' + s.status + ']' : '');
            return '<option value="' + escapeHtml(taskId) + '">' + escapeHtml(label) + '</option>';
        }).join('');
}

function onSessionPicked(taskId) {
    if (!taskId) {
        setLogsHtml('<pre style="background:#1e1e1e;color:#a19f9d;padding:12px 16px;border-radius:2px;font-family:Consolas,monospace;font-size:12px;margin:0;max-height:400px;overflow:auto;">Select a session to view logs.</pre>');
        return;
    }
    setLogsHtml('<pre style="background:#1e1e1e;color:#a19f9d;padding:12px 16px;border-radius:2px;font-family:Consolas,monospace;font-size:12px;margin:0;max-height:400px;overflow:auto;">Loading…</pre>');
    fetch('/api/sessions/' + encodeURIComponent(taskId) + '/events')
        .then(function(r) {
            if (!r.ok) return Promise.reject(r.status);
            return r.json();
        })
        .then(function(data) {
            var events = data.events || [];
            if (events.length === 0) {
                renderLogsText('No events recorded for this session.');
                return;
            }
            var lines = events.map(function(e) {
                var ts = (e.timestamp || '').replace('T', ' ').replace('Z', '');
                var dataStr = '';
                if (e.data) {
                    if (e.type === 'assistant.message' && e.data.content) {
                        dataStr = ' | ' + String(e.data.content).slice(0, 120).replace(/\n/g, '↵');
                    } else if (e.type === 'user.message' && e.data.content) {
                        dataStr = ' | ' + String(e.data.content).slice(0, 120);
                    } else if (e.data.message) {
                        dataStr = ' | ' + String(e.data.message).slice(0, 100);
                    } else if (e.data.model) {
                        dataStr = ' | model=' + e.data.model;
                    }
                }
                return ts + '  ' + (e.type || '?').padEnd(32) + dataStr;
            });
            if (data.truncated) lines.unshift('(showing last ' + events.length + ' of ' + data.total + ' events)');
            renderLogsText(lines.join('\n'));
        })
        .catch(function() {
            fallbackToSessionMeta(taskId);
        });
}

function fallbackToSessionMeta(taskId) {
    var sessions = [];
    var session = null;
    for (var i = 0; i < sessions.length; i++) {
        if ((sessions[i].taskId || sessions[i].id) === taskId) { session = sessions[i]; break; }
    }
    if (!session) {
        fetch('/api/sessions')
            .then(function(r) { return r.ok ? r.json() : Promise.reject(); })
            .then(function(data) {
                var list = data.sessions || [];
                for (var i = 0; i < list.length; i++) {
                    if ((list[i].taskId || list[i].id) === taskId) { session = list[i]; break; }
                }
                renderLogsText(JSON.stringify(buildMeta(taskId, session), null, 2));
            })
            .catch(function() {
                renderLogsText(JSON.stringify(buildMeta(taskId, null), null, 2));
            });
    } else {
        renderLogsText(JSON.stringify(buildMeta(taskId, session), null, 2));
    }
}

function buildMeta(taskId, session) {
    if (!session) return { taskId: taskId, error: 'Session not found.' };
    return {
        taskId:     session.taskId || session.id,
        status:     session.status,
        model:      session.model,
        eventCount: session.eventCount,
        steerCount: session.steerCount,
        createdAt:  session.createdAt,
    };
}

function renderLogsText(text) {
    setLogsHtml('<pre style="background:#1e1e1e;color:#d4d4d4;padding:12px 16px;border-radius:2px;font-family:Consolas,monospace;font-size:12px;margin:0;max-height:400px;overflow:auto;white-space:pre-wrap;word-break:break-all;">' + escapeHtml(text) + '</pre>');
}

function setLogsHtml(html) {
    var area = document.getElementById('sessionLogsArea');
    if (area) area.innerHTML = html;
}

function refreshSessionLogs() {
    var picker = document.getElementById('sessionPicker');
    if (picker && picker.value) {
        onSessionPicked(picker.value);
    } else {
        loadSessions();
    }
}

window.renderCloudShell = renderCloudShell;
window.onSessionPicked = onSessionPicked;
window.refreshSessionLogs = refreshSessionLogs;
window.launchCloudShell = launchCloudShell;
window.closeCloudShell = closeCloudShell;
registerBlade('cloud-shell', renderCloudShell);
})();