(function() {

// Cached entries: array of { id, login, avatarUrl, addedAt }
var _entries = null;

function renderAllowlist() {
    var content = document.getElementById('portalContent');
    if (!content) return;

    content.innerHTML = BladeShell({
        title: 'Allowlist',
        commandBar: CmdButton({ icon: 'refresh', label: 'Refresh', onclick: 'renderAllowlist()' }),
        content: '<div style="padding:20px;color:var(--color-text-secondary);">Loading allowlist…</div>'
    });

    fetch('/api/allowlist')
        .then(function(r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
        .then(function(data) {
            _entries = data.entries || (data.allowedIds || []).map(function(id) {
                return { id: String(id), login: null, avatarUrl: null, addedAt: null };
            });
            _renderAllowlist();
        })
        .catch(function(err) {
            _entries = [];
            var c = document.getElementById('portalContent');
            if (c) c.innerHTML = BladeShell({
                title: 'Allowlist',
                commandBar: CmdButton({ icon: 'refresh', label: 'Refresh', onclick: 'renderAllowlist()' }),
                content: MessageBanner(escapeHtml('Failed to load allowlist: ' + err), 'error', { html: true })
            });
        });
}

function _renderAllowlist() {
    var content = document.getElementById('portalContent');
    if (!content) return;

    var addForm =
        '<div style="background:#fff;border:1px solid #edebe9;border-radius:4px;padding:16px;margin-bottom:16px;box-shadow:0 1.6px 3.6px rgba(0,0,0,.07);">' +
        '<div style="font-size:13px;font-weight:600;margin-bottom:12px;">Add user</div>' +

        // Mode tabs
        '<div style="display:flex;gap:0;margin-bottom:14px;border:1px solid #8a8886;border-radius:2px;overflow:hidden;width:fit-content;">' +
        '<button id="addTabUsername" onclick="_allowlistTab(\'username\')" style="padding:5px 14px;font-size:12px;font-family:inherit;border:none;cursor:pointer;background:#0078D4;color:#fff;">By username</button>' +
        '<button id="addTabOrg" onclick="_allowlistTab(\'org\')" style="padding:5px 14px;font-size:12px;font-family:inherit;border:none;cursor:pointer;background:#fff;color:#323130;border-left:1px solid #8a8886;">From organization</button>' +
        '</div>' +

        // By username panel
        '<div id="addPanelUsername">' +
        '<div style="display:flex;gap:8px;align-items:flex-start;flex-wrap:wrap;">' +
        '<div>' +
        '<input type="text" id="newAllowlistUsername" placeholder="e.g. octocat or johndoe_mycompany" ' +
        'style="font-family:inherit;font-size:13px;padding:5px 8px;border:1px solid #8a8886;border-radius:2px;width:260px;" ' +
        'onkeydown="if(event.key===\'Enter\') _resolveAndAdd()" />' +
        '<div style="font-size:11px;color:#605e5c;margin-top:3px;">EMU users: include the org slug suffix, e.g. <code>johndoe_mycompany</code></div>' +
        '</div>' +
        '<button class="cmd-btn cmd-btn-primary" onclick="_resolveAndAdd()">' + cmdIcon('add') + ' Resolve &amp; Add</button>' +
        '</div>' +
        '<div id="resolvePreview" style="margin-top:10px;"></div>' +
        '</div>' +

        // From organization panel
        '<div id="addPanelOrg" style="display:none;">' +
        '<div style="display:flex;gap:8px;align-items:flex-start;flex-wrap:wrap;margin-bottom:10px;">' +
        '<div>' +
        '<input type="text" id="orgNameInput" placeholder="Organization login (e.g. my-emu-org)" ' +
        'style="font-family:inherit;font-size:13px;padding:5px 8px;border:1px solid #8a8886;border-radius:2px;width:240px;" ' +
        'onkeydown="if(event.key===\'Enter\') _loadOrgMembers()" />' +
        '<div style="font-size:11px;color:#605e5c;margin-top:3px;">For EMU orgs with private membership, enter a PAT below</div>' +
        '</div>' +
        '<button class="cmd-btn cmd-btn-primary" onclick="_loadOrgMembers()">' + cmdIcon('search') + ' Load Members</button>' +
        '</div>' +
        '<div style="display:flex;gap:8px;align-items:center;margin-bottom:10px;">' +
        '<input type="password" id="orgPatInput" placeholder="GitHub PAT (optional, for private/EMU orgs)" ' +
        'style="font-family:inherit;font-size:13px;padding:5px 8px;border:1px solid #8a8886;border-radius:2px;width:320px;" />' +
        '</div>' +
        '<div id="orgMembersArea"></div>' +
        '</div>' +

        '</div>';

    var authNotice = (_entries.length === 0 && typeof GITHUB_TOKEN_AUTH !== 'undefined' && !GITHUB_TOKEN_AUTH)
        ? MessageBanner('Auth is disabled — allowlist has no effect until GITHUB_TOKEN_AUTH is enabled.', 'warning', { html: false })
        : '';

    var tableHtml = DataTable({
        columns: [
            { key: 'avatar', label: '', render: function(r) {
                return r.avatarUrl
                    ? '<img src="' + escapeHtml(r.avatarUrl) + '&s=32" style="width:28px;height:28px;border-radius:50%;vertical-align:middle;" />'
                    : '<div style="width:28px;height:28px;border-radius:50%;background:#edebe9;display:inline-flex;align-items:center;justify-content:center;font-size:11px;color:#605e5c;">' + escapeHtml((r.login || r.id || '?').charAt(0).toUpperCase()) + '</div>';
            }},
            { key: 'login', label: 'Username', render: function(r) {
                return r.login
                    ? '<a href="https://github.com/' + escapeHtml(r.login) + '" target="_blank" style="color:#0078D4;text-decoration:none;">' + escapeHtml(r.login) + '</a>'
                    : '<span style="color:#605e5c;font-style:italic;">unknown</span>';
            }},
            { key: 'id', label: 'GitHub User ID', render: function(r) {
                return '<span style="font-family:monospace;font-size:12px;">' + escapeHtml(r.id) + '</span>';
            }},
            { key: 'addedAt', label: 'Added', render: function(r) {
                if (!r.addedAt) return '<span style="color:#605e5c;">—</span>';
                try { return new Date(r.addedAt).toLocaleDateString(); } catch(e) { return r.addedAt; }
            }},
            { key: 'actions', label: '', render: function(r) {
                return '<button class="cmd-btn" style="color:#a4262c;" onclick="_removeAllowlistEntry(\'' + escapeHtml(r.id) + '\')">' + cmdIcon('delete') + ' Remove</button>';
            }},
        ],
        rows: _entries,
        emptyText: 'Allowlist is empty — all authenticated users can connect.'
    });

    content.innerHTML = BladeShell({
        title: 'Allowlist',
        subtitle: 'GitHub users permitted to connect to the Copilot sandbox. Identified by numeric user ID.',
        commandBar: CmdButton({ icon: 'refresh', label: 'Refresh', onclick: 'renderAllowlist()' }),
        content: '<div style="padding:16px;">' + addForm + authNotice + tableHtml + '</div>'
    });
}

// ── Username resolution ───────────────────────────────────────────────────────

window._resolveAndAdd = function() {
    var input = document.getElementById('newAllowlistUsername');
    if (!input) return;
    var username = input.value.trim().replace(/^@/, '');
    if (!username) { showToast('Enter a GitHub username', 'warning'); return; }

    var preview = document.getElementById('resolvePreview');
    if (preview) preview.innerHTML = '<span style="font-size:12px;color:#605e5c;">Looking up @' + escapeHtml(username) + '…</span>';

    fetch('https://api.github.com/users/' + encodeURIComponent(username))
        .then(function(r) {
            if (r.status === 404) throw new Error('__notfound__');
            if (!r.ok) throw new Error('GitHub API error: HTTP ' + r.status);
            return r.json();
        })
        .then(function(user) {
            var id = String(user.id);
            var login = user.login;
            var avatarUrl = user.avatar_url || '';
            var name = user.name || login;

            if (_entries && _entries.some(function(e) { return e.id === id; })) {
                if (preview) preview.innerHTML = '';
                showToast('@' + login + ' is already in the allowlist', 'info');
                return;
            }

            if (preview) {
                preview.innerHTML =
                    '<div style="display:flex;align-items:center;gap:10px;background:#f1faf1;border:1px solid #bad7ba;border-radius:4px;padding:10px 14px;">' +
                    '<img src="' + escapeHtml(avatarUrl) + '&s=40" style="width:36px;height:36px;border-radius:50%;" />' +
                    '<div><div style="font-size:13px;font-weight:600;">@' + escapeHtml(login) + (name !== login ? ' <span style="font-weight:400;color:#605e5c;">(' + escapeHtml(name) + ')</span>' : '') + '</div>' +
                    '<div style="font-size:12px;color:#605e5c;">GitHub ID: ' + escapeHtml(id) + '</div></div>' +
                    '<button class="cmd-btn cmd-btn-primary" style="margin-left:auto;" onclick="_confirmAdd(\'' + escapeHtml(id) + '\',\'' + escapeHtml(login) + '\',\'' + escapeHtml(avatarUrl) + '\')">' + cmdIcon('add') + ' Confirm Add</button>' +
                    '</div>';
            }
        })
        .catch(function(err) {
            var isNotFound = String(err).indexOf('__notfound__') !== -1;
            var looksEmu = username.indexOf('_') !== -1;

            if (isNotFound && looksEmu) {
                // EMU users aren't in the public API — offer org browser + add-by-ID fallback
                var inferredOrg = username.split('_').slice(1).join('_');
                if (preview) preview.innerHTML =
                    '<div style="background:#fff4ce;border:1px solid #f0e6a0;border-radius:4px;padding:10px 14px;font-size:12px;">' +
                    '<div style="font-weight:600;color:#323130;margin-bottom:4px;">&#x26A0; EMU user — not accessible via public API</div>' +
                    '<div style="color:#605e5c;margin-bottom:8px;">Enterprise Managed Users don\'t appear in GitHub\'s public user search. Options:</div>' +
                    '<div style="display:flex;gap:8px;flex-wrap:wrap;">' +
                    '<button class="cmd-btn" onclick="_allowlistTab(\'org\');document.getElementById(\'orgNameInput\').value=\'' + escapeHtml(inferredOrg) + '\'">' + cmdIcon('group') + ' Browse "' + escapeHtml(inferredOrg) + '" org</button>' +
                    '<button class="cmd-btn" onclick="_showAddById()">' + cmdIcon('add') + ' Add by GitHub User ID</button>' +
                    '</div>' +
                    '</div>' +
                    '<div id="addByIdArea" style="display:none;margin-top:8px;display:flex;gap:8px;align-items:center;">' +
                    '<input type="number" id="addByIdInput" placeholder="GitHub numeric user ID" ' +
                    'style="font-family:inherit;font-size:13px;padding:5px 8px;border:1px solid #8a8886;border-radius:2px;width:200px;" />' +
                    '<button class="cmd-btn cmd-btn-primary" onclick="_confirmAddById()">' + cmdIcon('add') + ' Add</button>' +
                    '</div>';
            } else if (isNotFound) {
                var msg = 'User "' + username + '" not found on GitHub';
                if (preview) preview.innerHTML = '<span style="font-size:12px;color:#a4262c;">' + escapeHtml(msg) + '</span>';
                showToast(msg, 'error');
            } else {
                if (preview) preview.innerHTML = '<span style="font-size:12px;color:#a4262c;">' + escapeHtml(String(err)) + '</span>';
                showToast(String(err), 'error');
            }
        });
};

window._confirmAdd = function(id, login, avatarUrl) {
    if (!_entries) _entries = [];
    var newEntry = { id: id, login: login, avatarUrl: avatarUrl, addedAt: new Date().toISOString() };
    var newEntries = _entries.concat([newEntry]);
    _saveAllowlist(newEntries, function() {
        var input = document.getElementById('newAllowlistUsername');
        if (input) input.value = '';
    });
};

window._removeAllowlistEntry = function(id) {
    var entry = (_entries || []).find(function(e) { return e.id === id; });
    var label = (entry && entry.login) ? '@' + entry.login : 'user ' + id;
    if (!confirm('Remove ' + label + ' from allowlist?')) return;
    var newEntries = (_entries || []).filter(function(e) { return e.id !== id; });
    _saveAllowlist(newEntries, null);
};

function _saveAllowlist(newEntries, onSuccess) {
    fetch('/api/allowlist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            allowedIds: newEntries.map(function(e) { return e.id; }),
            entries: newEntries
        })
    })
    .then(function(r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then(function(data) {
        _entries = data.entries || newEntries;
        showToast('Allowlist updated', 'success');
        if (onSuccess) onSuccess();
        _renderAllowlist();
    })
    .catch(function(e) { showToast('Save failed: ' + e.message, 'error'); });
}

window._showAddById = function() {
    var area = document.getElementById('addByIdArea');
    if (area) { area.style.display = 'flex'; area.style.removeProperty('display'); area.style.display = 'flex'; }
};

window._confirmAddById = function() {
    var input = document.getElementById('addByIdInput');
    if (!input) return;
    var id = input.value.trim();
    if (!id || isNaN(Number(id))) { showToast('Enter a valid numeric GitHub user ID', 'warning'); return; }
    var usernameInput = document.getElementById('newAllowlistUsername');
    var login = usernameInput ? usernameInput.value.trim() : id;
    window._confirmAdd(id, login, '');
};



window._allowlistTab = function(tab) {
    var uPanel = document.getElementById('addPanelUsername');
    var oPanel = document.getElementById('addPanelOrg');
    var uTab = document.getElementById('addTabUsername');
    var oTab = document.getElementById('addTabOrg');
    if (!uPanel || !oPanel) return;
    if (tab === 'username') {
        uPanel.style.display = ''; oPanel.style.display = 'none';
        if (uTab) { uTab.style.background = '#0078D4'; uTab.style.color = '#fff'; }
        if (oTab) { oTab.style.background = '#fff'; oTab.style.color = '#323130'; }
    } else {
        uPanel.style.display = 'none'; oPanel.style.display = '';
        if (oTab) { oTab.style.background = '#0078D4'; oTab.style.color = '#fff'; }
        if (uTab) { uTab.style.background = '#fff'; uTab.style.color = '#323130'; }
    }
};

// ── Org member browser ────────────────────────────────────────────────────────

window._loadOrgMembers = function() {
    var orgInput = document.getElementById('orgNameInput');
    var patInput = document.getElementById('orgPatInput');
    var area = document.getElementById('orgMembersArea');
    if (!orgInput || !area) return;
    var org = orgInput.value.trim();
    if (!org) { showToast('Enter an organization login', 'warning'); return; }
    var pat = patInput ? patInput.value.trim() : '';

    area.innerHTML = '<span style="font-size:12px;color:#605e5c;">Loading members of <strong>' + escapeHtml(org) + '</strong>…</span>';

    var headers = { 'Accept': 'application/vnd.github+json' };
    if (pat) headers['Authorization'] = 'Bearer ' + pat;

    fetch('https://api.github.com/orgs/' + encodeURIComponent(org) + '/members?per_page=100', { headers: headers })
        .then(function(r) {
            if (r.status === 404) throw new Error('Organization "' + org + '" not found');
            if (r.status === 403) throw new Error('Access denied — provide a PAT with org:read scope');
            if (!r.ok) throw new Error('GitHub API error: HTTP ' + r.status);
            return r.json();
        })
        .then(function(members) {
            if (!members || members.length === 0) {
                area.innerHTML = '<span style="font-size:12px;color:#605e5c;">No public members found. For EMU or private orgs, provide a PAT.</span>';
                return;
            }
            var existingIds = (_entries || []).map(function(e) { return e.id; });
            var rows = members.map(function(m) {
                var id = String(m.id);
                var login = m.login || '';
                var avatar = m.avatar_url || '';
                var already = existingIds.indexOf(id) !== -1;
                return '<div style="display:flex;align-items:center;gap:10px;padding:7px 0;border-bottom:1px solid #f3f2f1;">' +
                    '<img src="' + escapeHtml(avatar) + '&s=28" style="width:28px;height:28px;border-radius:50%;" />' +
                    '<span style="font-size:13px;flex:1;"><a href="https://github.com/' + escapeHtml(login) + '" target="_blank" style="color:#0078D4;text-decoration:none;">@' + escapeHtml(login) + '</a>' +
                    '<span style="font-size:11px;color:#605e5c;margin-left:6px;">ID ' + escapeHtml(id) + '</span></span>' +
                    (already
                        ? '<span style="font-size:11px;color:#107c10;">✓ Added</span>'
                        : '<button class="cmd-btn cmd-btn-primary" style="font-size:11px;padding:3px 8px;" onclick="_confirmAdd(\'' + escapeHtml(id) + '\',\'' + escapeHtml(login) + '\',\'' + escapeHtml(avatar) + '\')">' + cmdIcon('add') + ' Add</button>'
                    ) +
                    '</div>';
            }).join('');
            area.innerHTML =
                '<div style="font-size:12px;color:#605e5c;margin-bottom:6px;">' + members.length + ' member(s) in <strong>' + escapeHtml(org) + '</strong></div>' +
                '<div style="max-height:300px;overflow-y:auto;">' + rows + '</div>';
        })
        .catch(function(err) {
            area.innerHTML = '<span style="font-size:12px;color:#a4262c;">' + escapeHtml(String(err)) + '</span>';
            showToast(String(err), 'error');
        });
};


window._addAllowlistEntry = window._resolveAndAdd;
window._removeAllowlistEntry = _removeAllowlistEntry;
registerBlade('allowlist', renderAllowlist);
})();
