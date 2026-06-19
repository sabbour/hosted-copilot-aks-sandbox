(function() {

function renderSessionsList() {
    var content = document.getElementById('portalContent');
    if (!content) return;

    content.innerHTML = BladeShell({
        title: 'Sessions',
        commandBar: CmdButton({ icon: 'refresh', label: 'Refresh', onclick: 'renderSessionsList()' }),
        content: '<div style="padding:20px;color:var(--color-text-secondary);">Loading sessions...</div>'
    });

    fetch('/api/sessions')
        .then(function(r) { if (!r.ok) throw new Error(r.status); return r.json(); })
        .then(function(data) { _renderTable(Array.isArray(data) ? data : (data.sessions || [])); })
        .catch(function(err) { _renderError('Failed to load sessions: ' + err); });
}

function _renderTable(sessions) {
    var content = document.getElementById('portalContent');
    if (!content) return;

    content.innerHTML = BladeShell({
        title: 'Sessions',
        commandBar: CmdButton({ icon: 'refresh', label: 'Refresh', onclick: 'renderSessionsList()' }),
        content: DataTable({
            columns: [
                { key: 'id',         label: 'Task ID',   render: function(r) { return '<span title="' + escapeHtml(r.id) + '" style="font-family:monospace;font-size:12px;">' + escapeHtml((r.id || '').slice(0, 8)) + '…</span>'; } },
                { key: 'status',     label: 'Status',    render: function(r) { return _sessionBadge(r.status); } },
                { key: 'ownerLogin', label: 'Owner' },
                { key: 'model',      label: 'Model',     render: function(r) { return r.model ? '<span style="font-size:12px;">' + escapeHtml(r.model) + '</span>' : '—'; } },
                { key: 'sandboxId',  label: 'Sandbox',   render: function(r) { return r.sandboxId ? '<span style="font-family:monospace;font-size:12px;">' + escapeHtml((r.sandboxId || '').slice(0, 12)) + '…</span>' : '—'; } },
                { key: 'createdAt',  label: 'Created',   render: function(r) { return formatDateTime(r.createdAt); } },
                { key: 'eventCount', label: 'Events' },
                { key: 'steerCount', label: 'Steers' },
                { key: 'actions',    label: 'Actions',   render: function(r) { return '<button class="cmd-btn cmd-btn-danger" onclick="event.stopPropagation();_deleteSession(\'' + escapeHtml(r.id) + '\')">' + cmdIcon('delete') + ' Delete</button>'; } },
            ],
            rows: sessions.map(function(s) {
                var ownerLogin = (s.owner && s.owner.login) ? s.owner.login : (typeof s.owner === 'string' ? s.owner : '—');
                return { id: s.taskId || s.id, status: s.status, ownerLogin: ownerLogin, model: s.model, sandboxId: s.sandboxId, createdAt: s.createdAt, eventCount: s.eventCount, steerCount: s.steerCount, actions: '' };
            }),
            emptyText: 'No active sessions found.'
        })
    });
}

function _sessionBadge(status) {
    if (status === 'active')     return '<span class="status-badge status-success">Running</span>';
    if (status === 'terminated') return '<span class="status-badge status-default">Terminated</span>';
    return getStatusBadgeHtml(status);
}

window._deleteSession = function(id) {
    if (!confirm('Terminate session ' + id + '?')) return;
    fetch('/api/sessions/' + encodeURIComponent(id), { method: 'DELETE' })
        .then(function(r) { if (!r.ok) throw new Error(r.status); })
        .then(function() { showToast('Session ' + id + ' terminated', 'success'); renderSessionsList(); })
        .catch(function(e) { showToast('Delete failed: ' + e.message, 'error'); });
};

function _renderError(msg) {
    var content = document.getElementById('portalContent');
    if (!content) return;
    content.innerHTML = BladeShell({
        title: 'Sessions',
        commandBar: CmdButton({ icon: 'refresh', label: 'Refresh', onclick: 'renderSessionsList()' }),
        content: MessageBanner(escapeHtml(msg), 'error', { html: true })
    });
}

window.renderSessionsList = renderSessionsList;
registerBlade('sessions-list', renderSessionsList);
})();