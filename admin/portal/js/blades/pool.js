(function() {

function renderPool() {
    var content = document.getElementById('portalContent');
    if (!content) return;

    content.innerHTML = BladeShell({
        title: 'Warm Pool',
        commandBar: CmdButton({ icon: 'refresh', label: 'Refresh', onclick: 'renderPool()' }),
        content: '<div style="padding:20px;color:var(--color-text-secondary);">Loading pool status...</div>'
    });

    fetch('/api/pool')
        .then(function(r) { if (!r.ok) throw new Error(r.status); return r.json(); })
        .then(function(data) { _renderPool(data); })
        .catch(function(err) { _renderPoolError('Failed to load pool: ' + err); });
}

function _renderPool(data) {
    var content = document.getElementById('portalContent');
    if (!content) return;

    var active     = data.active     || 0;
    var terminated = data.terminated || 0;
    var total      = data.total      || (active + terminated);
    var wp         = data.warmPool   || {};
    var pods       = data.warmPods   || data.pods || [];

    var warmLabel = (wp.desired > 0)
        ? wp.ready + '/' + wp.desired + ' ready'
        : (pods.length > 0 ? pods.length + ' pods' : '—');

    var kpis = KpiRow([
        { label: 'Active Sessions',     value: active },
        { label: 'Terminated Sessions', value: terminated },
        { label: 'Total Sessions',      value: total },
        { label: 'Warm Pods',           value: pods.length + (wp.desired > 0 ? ' (' + wp.ready + '/' + wp.desired + ' ready)' : '') },
    ]);

    var podsTable = pods.length > 0
        ? DataTable({
            columns: [
                { key: 'name',   label: 'Pod Name' },
                { key: 'image',  label: 'Image' },
                { key: 'status', label: 'Status', render: function(r) { return getStatusBadgeHtml(r.status); } },
                { key: 'age',    label: 'Age' },
            ],
            rows: pods.map(function(p) { return { name: p.name, image: p.image, status: p.status, age: p.age }; }),
            emptyText: 'No warm pods available.'
        })
        : '<div style="padding:16px;color:var(--color-text-secondary);font-size:13px;">No warm pod data available.</div>';

    content.innerHTML = BladeShell({
        title: 'Warm Pool',
        subtitle: 'Live status of the Copilot sandbox session pool.',
        commandBar: CmdButton({ icon: 'refresh', label: 'Refresh', onclick: 'renderPool()' }),
        content: kpis +
            '<div class="card-section"><h2 class="section-title">Warm Pods</h2>' + podsTable + '</div>'
    });
}

function _renderPoolError(msg) {
    var content = document.getElementById('portalContent');
    if (!content) return;
    content.innerHTML = BladeShell({
        title: 'Warm Pool',
        commandBar: CmdButton({ icon: 'refresh', label: 'Refresh', onclick: 'renderPool()' }),
        content: MessageBanner(escapeHtml(msg), 'error', { html: true })
    });
}

window.renderPool = renderPool;
registerBlade('pool', renderPool);
})();