// ========================================
// Portal Prototype Framework — Core
// Navigation, routing, state, sidebar, loader, init
// History-based navigation with hash URLs
//
// Product-specific routing, sidebar, breadcrumbs,
// and wizard dispatch live in js/app.js.
// ========================================

// ---- Global State ----
let currentView = 'landing';
let currentManager = null;       // Selected top-level resource
// Add product-specific state variables here as needed, e.g.:
// let currentProject = null;
// let currentSubResource = null;
let sidebarCollapsed = false;
let landingCategory = 'all';

// Internal flag to prevent recursive pushState during popstate handling
let _isPopState = false;

// ---- Loader ----

function showAzureLoader(msg) {
    const loader = document.getElementById('azureLoader');
    if (loader) loader.classList.add('visible');
    var textEl = document.getElementById('azureLoaderText');
    if (textEl) textEl.textContent = msg || 'Loading...';
}
function updateAzureLoaderText(msg) {
    var textEl = document.getElementById('azureLoaderText');
    if (textEl) textEl.textContent = msg || '';
}
function hideAzureLoader() {
    const loader = document.getElementById('azureLoader');
    if (loader) loader.classList.remove('visible');
}

// ---- Hash ↔ State ----
// _viewToSegment, _stateToHash(), _hashToState() are defined in js/app.js

// ---- Navigation ----

function filterLandingCategory(category) {
    landingCategory = category;
    if (currentView !== 'landing') {
        navigateTo('landing');
        return;
    }
    document.querySelectorAll('.landing-category-section').forEach(sec => {
        sec.style.display = (category === 'all' || sec.dataset.category === category) ? '' : 'none';
    });
    const qa = document.querySelector('.landing-quick-access');
    if (qa) qa.style.display = category === 'all' ? '' : 'none';
    renderSidebar();
}

// Views where the sidebar should be hidden (top-level resource list pages)
const _noSidebarViews = ['landing', 'resources-list'];

function navigateTo(view, opts = {}) {
    console.log('[navigateTo] view:', view, 'opts:', JSON.stringify(opts), 'prev:', currentView, 'manager:', currentManager);
    currentView = view;
    if (_noSidebarViews.includes(view)) {
        currentManager = null;
    }
    if (opts.manager !== undefined) currentManager = opts.manager;

    // Reset readiness tab when navigating to cluster-readiness
    if (view === 'cluster-readiness' && typeof currentReadinessTab !== 'undefined') {
        currentReadinessTab = opts.tab || 'cluster-config';
    }
    // Set blade menu view if specified (for K8s resource views)
    if (opts.bladeMenuView) {
        window._bladeMenuViewForHash = opts.bladeMenuView;
        // Directly set _bladeMenuView via a global setter (avoids double render)
        window._setBladeMenuViewDirect = opts.bladeMenuView;
    } else {
        window._bladeMenuViewForHash = null;
    }
    // Map additional opts to state variables as needed, e.g.:
    // if (opts.project !== undefined) currentProject = opts.project;

    // Update URL hash (skip during popstate to avoid duplicate entries)
    if (!_isPopState) {
        const newHash = _stateToHash();
        if (window.location.hash !== newHash) {
            history.pushState(null, '', newHash);
        }
    }

    // Open wizard if requested via opts (dispatched to app.js)
    if (opts.wizard && typeof _handleWizardOpen === 'function') {
        _handleWizardOpen(opts);
    }

    showAzureLoader();
    renderSidebar();

    // Toggle sidebar visibility for resource list vs detail views
    const sidebarEl = document.getElementById('portalSidebar');
    if (sidebarEl) {
        sidebarEl.style.display = _noSidebarViews.includes(currentView) ? 'none' : '';
    }

    setTimeout(() => {
        try {
            renderView();
        } catch (err) {
            console.error('[navigateTo] renderView error for view:', currentView, err);
            const content = document.getElementById('portalContent');
            if (content) content.innerHTML = `<div class="blade" style="padding:40px 20px;"><h2>Error rendering view</h2><pre style="color:var(--color-error);white-space:pre-wrap;">${String(err)}</pre></div>`;
        }
        document.querySelector('.portal-content')?.scrollTo(0, 0);
        hideAzureLoader();
        // Update Copilot panel context when navigating
        if (typeof copilotPanel !== 'undefined' && copilotPanel.updateContext) {
            copilotPanel.updateContext();
        }
    }, 350);
}

// ---- Sidebar ----
// renderSidebar() is defined in js/app.js (product-specific)

// ---- View Router ----
// Register blades by calling registerBlade(viewName, renderFunction)
const _bladeRegistry = {};

function registerBlade(viewName, renderFn) {
    _bladeRegistry[viewName] = renderFn;
}

function renderView() {
    console.log('[renderView] currentView:', currentView, 'currentManager:', currentManager);
    const content = document.getElementById('portalContent');
    if (!content) return;

    const renderFn = _bladeRegistry[currentView];
    if (renderFn) {
        renderFn();
    } else {
        // Fallback: try landing
        const landing = _bladeRegistry['landing'];
        if (landing) landing();
        else content.innerHTML = '<p>View not found.</p>';
    }
}

// ---- Panel (side panel) ----

function openPanel(renderFnOrOpts) {
    const overlay = document.getElementById('panelOverlay');
    const container = document.getElementById('panelContainer');
    if (!overlay || !container) return;
    container.innerHTML = '';
    if (typeof renderFnOrOpts === 'function') {
        renderFnOrOpts(container);
    } else {
        // Object form: { title, content, width }
        var opts = renderFnOrOpts || {};
        var w = opts.width || '480px';
        container.style.maxWidth = w;
        var closeBtn = '<button onclick="closePanel()" style="position:absolute;top:16px;right:16px;' +
            'background:none;border:none;cursor:pointer;font-size:18px;color:#605e5c;line-height:1;" ' +
            'title="Close">✕</button>';
        container.innerHTML =
            '<div style="position:relative;padding:20px 24px 8px;">' +
            (opts.title ? '<div style="font-size:16px;font-weight:600;color:#323130;margin-bottom:4px;padding-right:32px;">' +
                escapeHtml(opts.title) + '</div>' : '') +
            closeBtn + '</div>' +
            '<div style="overflow-y:auto;max-height:calc(100vh - 100px);">' + (opts.content || '') + '</div>';
    }
    overlay.style.display = 'flex';
    setTimeout(() => overlay.classList.add('panel-visible'), 10);
}

function closePanel() {
    const overlay = document.getElementById('panelOverlay');
    if (!overlay) return;
    overlay.classList.remove('panel-visible');
    setTimeout(() => { overlay.style.display = 'none'; }, 300);
}

// ---- Notification Panel ----

function toggleNotifications() {
    const panel = document.getElementById('notificationPanel');
    if (panel) panel.classList.toggle('notif-open');
}

// ---- Init ----

document.addEventListener('DOMContentLoaded', () => {
    const hamburger = document.querySelector('.topbar-hamburger');
    if (hamburger) {
        hamburger.addEventListener('click', () => {
            sidebarCollapsed = !sidebarCollapsed;
            document.querySelector('.portal-sidebar')?.classList.toggle('collapsed', sidebarCollapsed);
        });
    }

    const notifBtn = document.getElementById('notificationBtn');
    if (notifBtn) notifBtn.addEventListener('click', toggleNotifications);

    document.addEventListener('click', (e) => {
        const panel = document.getElementById('notificationPanel');
        const btn = document.getElementById('notificationBtn');
        if (panel && panel.classList.contains('notif-open') && !panel.contains(e.target) && !btn.contains(e.target)) {
            panel.classList.remove('notif-open');
        }
    });

    const panelOverlay = document.getElementById('panelOverlay');
    if (panelOverlay) {
        panelOverlay.addEventListener('click', (e) => {
            if (e.target === panelOverlay) closePanel();
        });
    }

    // Handle browser back/forward buttons
    window.addEventListener('popstate', () => {
        const parsed = _hashToState(window.location.hash);
        _isPopState = true;
        // If navigating away from a wizard, close the overlay
        if (wizardMode && !parsed.opts.wizard) {
            const overlay = document.getElementById('wizardOverlay');
            if (overlay) overlay.style.display = 'none';
            wizardMode = '';
            wizardStep = 1;
            wizardState = {};
        }
        navigateTo(parsed.view, parsed.opts);
        _isPopState = false;
    });

    // Deep-link: restore state from URL hash on initial load
    // If MSAL has a cached session, don't render yet — initAuth() at 500ms will
    // set azureAuth.isAuthenticated, trigger refreshLiveData, and call renderView
    // after cluster data is loaded. We just need to make sure currentView/currentManager
    // are set from the hash so renderView() targets the right blade.
    const hasMsalSession = localStorage.getItem('aks-readiness-authenticated') === 'true';

    const initial = _hashToState(window.location.hash);
    if (hasMsalSession) {
        console.log('[core] MSAL session detected — setting state from hash but deferring render');
        // Set the navigation state so when renderView() is called after data loads,
        // it renders the correct view (not the default landing page)
        currentView = initial.view || 'landing';
        if (initial.opts && initial.opts.manager) currentManager = initial.opts.manager;
        if (initial.opts && initial.opts.tab && typeof currentReadinessTab !== 'undefined') {
            currentReadinessTab = initial.opts.tab;
        }
        if (initial.opts && initial.opts.bladeMenuView) {
            window._bladeMenuViewForHash = initial.opts.bladeMenuView;
            window._setBladeMenuViewDirect = initial.opts.bladeMenuView;
            window._currentBladeMenuView = initial.opts.bladeMenuView;
        }
        window._deferredInitialView = initial;
        // Hide the portal sidebar for cluster views (blade has its own menu)
        const sidebarEl = document.getElementById('portalSidebar');
        if (sidebarEl && _noSidebarViews.includes(currentView)) {
            sidebarEl.style.display = 'none';
        }
        // Don't call navigateTo — that would render with empty data
    } else {
        navigateTo(initial.view, initial.opts);
    }
});
