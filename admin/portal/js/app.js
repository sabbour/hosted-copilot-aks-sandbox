// ========================================
// App Configuration — GitHub Copilot Kubernetes Sandbox Manager
// Product-specific routing, sidebar, breadcrumbs, icons.
// ========================================

// ---- Product Identity ----
const APP_TITLE = 'Copilot Sandbox Manager for AKS';
const APP_WIZARD_MODE = null;

// ---- Product Icons ----
Object.assign(ICONS, {
    sessions:        'fluent/apps-list.svg',
    allowlist:       'fluent/person-key.svg',
    pool:            'fluent/cloud.svg',
    audit:           'fluent/clipboard-task-list.svg',
    connect:         'fluent/connected.svg',
    copilot:         'fluent/bot.svg',
    'cloud-shell':   'fluent/code.svg',
    'cluster-setup': 'fluent/launcher-settings.svg',
    'llm-config':    'fluent/bot.svg',
});

// ---- View → URL Segment Map ----
const _viewToSegment = {
    'sessions-list': 'sessions',
    'allowlist':     'allowlist',
    'pool':          'pool',
    'audit':         'audit',
    'connect':       'connect',
    'cloud-shell':   'cloud-shell',
    'cluster-setup': 'cluster-setup',
    'llm-config':    'llm-config',
};

// ---- Sidebar always visible ----
// Remove landing/resources-list from the no-sidebar list so sidebar shows on all our views
(function() {
    var toRemove = ['landing', 'resources-list'];
    toRemove.forEach(function(v) {
        var idx = _noSidebarViews.indexOf(v);
        if (idx !== -1) _noSidebarViews.splice(idx, 1);
    });
})();

// ---- Hash State ----

function _stateToHash() {
    var seg = _viewToSegment[currentView];
    if (seg) return '#/' + seg;
    return '#/sessions';
}

function _hashToState(hash) {
    var path = (hash || '').replace(/^#\/?/, '');
    var segToView = {};
    Object.keys(_viewToSegment).forEach(function(v) { segToView[_viewToSegment[v]] = v; });
    var view = segToView[path] || 'sessions-list';
    return { view: view, opts: {} };
}

// ---- Wizard Registry ----
var _wizardRegistry = {};
function registerWizard(mode, config) { _wizardRegistry[mode] = config; }
function _wizardMaxSteps() { var e = _wizardRegistry[wizardMode]; if (!e) return 1; return typeof e.maxSteps === 'function' ? e.maxSteps() : e.maxSteps; }
function wizardCreate() { var e = _wizardRegistry[wizardMode]; if (e && e.create) e.create(); }
function renderWizardStep() { var c = document.getElementById('wizardContainer'); if (!c) return; var e = _wizardRegistry[wizardMode]; if (e && e.render) e.render(c); }
function _handleWizardOpen() {}

// ---- Sidebar ----

function renderSidebar() {
    var sidebar = document.getElementById('portalSidebar');
    if (!sidebar) return;

    var views = [
        { view: 'sessions-list', icon: 'sessions',        label: 'Sessions' },
        { view: 'allowlist',     icon: 'allowlist',        label: 'Allowlist' },
        { view: 'pool',          icon: 'pool',             label: 'Pool' },
        { view: 'audit',         icon: 'audit',            label: 'Audit Log' },
        { view: 'connect',       icon: 'connect',          label: 'Connect' },
        { view: 'cloud-shell',   icon: 'cloud-shell',      label: 'Cloud Shell' },
        { view: 'llm-config',    icon: 'llm-config',       label: 'Model Source' },
        { view: 'cluster-setup', icon: 'cluster-setup',    label: 'Cluster Setup' },
    ];

    var html = '<div class="sidebar-section-title" style="display:flex;align-items:center;gap:8px;">' +
        azIcon(ICONS.copilot, 'icon-md') + ' Copilot Sandbox</div>';

    views.forEach(function(item) {
        var active = (currentView === item.view) ? ' active' : '';
        html += '<a class="sidebar-nav-item' + active + '" onclick="navigateTo(\'' + item.view + '\')" style="cursor:pointer;">' +
            '<span class="nav-icon">' + navIcon(item.icon) + '</span> ' + item.label + '</a>';
    });

    sidebar.innerHTML = html;
}

// ---- Breadcrumbs ----

function getBreadcrumbs() {
    var labels = {
        'sessions-list': 'Sessions',
        'allowlist':     'Allowlist',
        'pool':          'Pool',
        'audit':         'Audit Log',
        'connect':       'Connect',
        'cloud-shell':   'Cloud Shell',
        'cluster-setup': 'Cluster Setup',
        'llm-config':    'Model Source',
    };
    return [
        { label: 'Home', view: 'sessions-list', opts: {} },
        { label: labels[currentView] || currentView },
    ];
}

