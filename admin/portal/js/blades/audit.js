(function() {

function renderAudit() {
    var content = document.getElementById('portalContent');
    if (!content) return;

    content.innerHTML = BladeShell({
        title: 'Audit Log',
        commandBar: CmdButton({ icon: 'refresh', label: 'Refresh', onclick: 'renderAudit()' }),
        content: '<div style="padding:20px;color:var(--color-text-secondary);">Loading audit log...</div>'
    });

    fetch('/api/audit')
        .then(function(r) { if (!r.ok) throw new Error(r.status); return r.json(); })
        .then(function(data) { _renderAudit(Array.isArray(data) ? data : (data.log || [])); })
        .catch(function(err) { _renderAuditError('Failed to load audit log: ' + err); });
}

function _renderAudit(entries) {
    var content = document.getElementById('portalContent');
    if (!content) return;

    content.innerHTML = BladeShell({
        title: 'Audit Log',
        subtitle: 'Authentication events for the Copilot sandbox gateway.',
        commandBar: CmdButton({ icon: 'refresh', label: 'Refresh', onclick: 'renderAudit()' }),
        content: DataTable({
            columns: [
                { key: 'ts',     label: 'Timestamp', render: function(r) { return '<span style="font-size:12px;font-family:monospace;">' + escapeHtml(formatDateTime(r.ts)) + '</span>'; } },
                { key: 'event',  label: 'Event',     render: function(r) { return _eventBadge(r.event); } },
                { key: 'userId', label: 'User ID' },
                { key: 'login',  label: 'Login' },
                { key: 'taskId', label: 'Task ID',   render: function(r) { return r.taskId ? '<span style="font-family:monospace;font-size:12px;">' + escapeHtml(r.taskId) + '</span>' : '<span style="color:var(--color-text-disabled);">—</span>'; } },
            ],
            rows: entries.map(function(e) {
                return { ts: e.ts, event: e.event, userId: e.userId || e.user_id || '', login: e.login || '', taskId: e.taskId || e.task_id || '' };
            }),
            emptyText: 'No audit log entries found.'
        })
    });
}

function _eventBadge(event) {
    if (event === 'auth_ok')      return '<span class="status-badge status-success">auth_ok</span>';
    if (event === 'auth_denied')  return '<span class="status-badge status-failed">auth_denied</span>';
    if (event === 'auth_blocked') return '<span class="status-badge status-warning">auth_blocked</span>';
    return '<span class="status-badge status-default">' + escapeHtml(event) + '</span>';
}

function _renderAuditError(msg) {
    var content = document.getElementById('portalContent');
    if (!content) return;
    content.innerHTML = BladeShell({
        title: 'Audit Log',
        commandBar: CmdButton({ icon: 'refresh', label: 'Refresh', onclick: 'renderAudit()' }),
        content: MessageBanner(escapeHtml(msg), 'error', { html: true })
    });
}

window.renderAudit = renderAudit;
registerBlade('audit', renderAudit);
})();