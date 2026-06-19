// ========================================
// Portal Prototype Framework — Icon Helper
// Centralized Azure icon references
// Uses SVG files from azure/icons/ when available
// Product-specific icon keys are added in js/app.js
// via Object.assign(ICONS, { ... })
// ========================================

// Base path for Azure icons
const ICON_BASE = 'azure/icons';

/**
 * Returns an <img> tag for an Azure SVG icon.
 * @param {string} path - Relative path under azure/icons/ (e.g., 'compute/kubernetes-services.svg')
 * @param {string} size - CSS class: 'icon-sm' (16px), 'icon-md' (20px), 'icon-lg' (24px), 'icon-xl' (32px), 'icon-xxl' (40px)
 * @param {string} alt - Alt text for accessibility
 * @param {string} extraClass - Additional CSS classes
 */
function azIcon(path, size = 'icon-md', alt = '', extraClass = '') {
    // Auto-resolve ICONS keys (e.g. 'aks' → 'compute/kubernetes-services.svg')
    const resolved = ICONS[path] || path;
    const cls = ['az-icon', size, extraClass].filter(Boolean).join(' ');
    return `<img src="${ICON_BASE}/${resolved}" class="${cls}" alt="${escapeHtml(alt)}" draggable="false">`;
}

// ---- Icon Path Constants ----
// Organized by category to make finding icons easy

const ICONS = {
    // ---- Generic View Icons ----
    overview:           'fluent/gauge.svg',
    projects:           'fluent/folder.svg',
    observability:      'fluent/gauge.svg',
    settings:           'fluent/options.svg',

    // ---- Landing Page & Service Icons ----
    // Product-specific landing icons added via Object.assign in js/app.js
    virtualMachines:    'compute/virtual-machine.svg',
    cloud:              'fluent/cloud.svg',
    location:           'fluent/location.svg',
    globe:              'fluent/globe.svg',

    // ---- Topbar Icons ----
    cloudShell:         'fluent/connected.svg',
    notifications:      'fluent/alert.svg',
    settingsGear:       'fluent/options.svg',
    help:               'general/help-and-support.svg',

    // ---- Wizard / Concept Icons ----
    locationPin:        'fluent/location.svg',
    shield:             'fluent/lock-shield.svg',
    globeMulti:         'fluent/globe.svg',
    globeFlex:          'fluent/globe-arrow-forward.svg',
    lightbulb:          'fluent/lightbulb.svg',
    folder:             'fluent/folder.svg',
    flash:              'fluent/flash.svg',
    chartBar:           'fluent/data-bar-vertical.svg',
    money:              'fluent/money.svg',
    scaleBalance:       'fluent/arrow-split.svg',
    clipboard:          'fluent/clipboard-task.svg',
    brainCircuit:       'fluent/brain-circuit.svg',

    // ---- Command Bar Icons (Fluent UI) ----
    add:                'fluent/add.svg',
    back:               'fluent/arrow-left.svg',
    refresh:            'fluent/arrow-sync.svg',
    delete:             'fluent/delete.svg',
    connect:            'fluent/connected.svg',
    copy:               'fluent/copy.svg',
    edit:               'fluent/edit.svg',
    download:           'fluent/arrow-download.svg',
    filter:             'fluent/filter.svg',
    key:                'fluent/key.svg',
    code:               'fluent/code.svg',
    launch:             'fluent/open.svg',
    close:              'fluent/dismiss.svg',
    restart:            'fluent/arrow-sync.svg',
    columns:            'fluent/list.svg',
    chevronDown:        'fluent/chevron-down.svg',
    chevronUp:          'fluent/chevron-up.svg',
    chevronLeft:        'fluent/chevron-left.svg',
    chevronRight:       'fluent/chevron-right.svg',
    checkmark:          'fluent/checkmark.svg',
    link:               'fluent/link.svg',
    save:               'fluent/document-save.svg',
    document:           'fluent/document.svg',
    print:              'fluent/document-print.svg',
    feedback:           'fluent/comment.svg',
    cubeAdd:            'fluent/cube-add.svg',
    eye:                'fluent/eye.svg',
    more:               'fluent/more-horizontal.svg',
    pipeline:           'fluent/pipeline.svg',
    bot:                'fluent/bot.svg',
    agents:             'fluent/agents.svg',
    broom:              'fluent/broom.svg',
    'arrow-right':      'fluent/arrow-right.svg',
    autoFixed:          'fluent/arrow-sync-checkmark.svg',
    bookOpen:           'fluent/book-open.svg',
    folderOpen:         'fluent/folder-open.svg',

    // ---- Status Icons (Azure — multi-color, purpose-built) ----
    statusSuccess:      'status/success.svg',
    statusFailed:       'status/failed.svg',
    statusWarning:      'status/warning.svg',
    statusInfo:         'status/info.svg',
    statusPending:      'status/pending.svg',
    statusRunning:      'status/running.svg',
    statusError:        'status/error.svg',
    statusDisabled:     'status/disabled.svg',
    statusCancelled:    'status/cancelled.svg',

    // ---- Wizard / Dialog Icons ----
    warning:            'status/warning.svg',
    info:               'status/info.svg',
    important:          'status/error.svg',
    error:              'status/error.svg',
    success:            'status/success.svg',

    // ---- Cost & Networking Icons ----
    costAnalysis:       'fluent/money-calculator.svg',
    networking:         'fluent/globe.svg',
    gateway:            'fluent/arrow-split.svg',
    networkSettings:    'fluent/globe-shield.svg',

    // ---- Menu / Misc Icons ----
    allServices:        'commands/all-services.svg',
    favorite:           'commands/favorite.svg',
    history:            'commands/history.svg',
    hamburger:          'commands/hamburger.svg',
    avatar:             'commands/avatar-default.svg',
    person:             'fluent/person.svg',
    azureA:             'commands/azure-a.svg',

};

// ---- Convenience Functions ----

/** Sidebar nav icon (20px) */
function navIcon(iconKey) {
    const path = ICONS[iconKey];
    if (path) return azIcon(path, 'icon-md', iconKey);
    return '';
}

/** Command bar icon (16px) */
function cmdIcon(iconKey) {
    const path = ICONS[iconKey];
    if (!path) return '';
    return azIcon(path, 'icon-sm', iconKey);
}

/** Landing page card icon (32px) */
function cardIcon(iconKey) {
    const path = ICONS[iconKey];
    if (path) return azIcon(path, 'icon-xl', iconKey);
    return '';
}

/** Landing page quick access icon (24px) */
function quickIcon(iconKey) {
    const path = ICONS[iconKey];
    if (path) return azIcon(path, 'icon-lg', iconKey);
    return '';
}

/** Status icon (16px) for toasts, banners */
function statusIcon(type) {
    const map = {
        success: ICONS.statusSuccess,
        error: ICONS.statusError,
        warning: ICONS.statusWarning,
        info: ICONS.statusInfo,
    };
    const path = map[type] || map.info;
    return azIcon(path, 'icon-sm', type);
}

/** Topbar icon (18px) */
function topbarIcon(iconKey) {
    const path = ICONS[iconKey];
    if (!path) return '';
    return azIcon(path, 'icon-topbar', iconKey);
}

/** Dialog icon (24px) */
function dialogIcon(iconKey) {
    const path = ICONS[iconKey];
    if (!path) return '';
    return azIcon(path, 'icon-lg', iconKey);
}

/**
 * Returns an inline SVG provider icon for model catalog cards.
 * Designed to match the icon style seen on HuggingFace / GitHub Models.
 */
function getProviderIcon(provider) {
    const icons = {
        'Meta': '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-1 15.5v-4.17L7.12 17.2c-.39.39-1.02.39-1.41 0a.996.996 0 010-1.41L9.59 12H5.5a1 1 0 010-2h4.09L5.71 6.12a.996.996 0 111.41-1.41L11 8.59V4.5a1 1 0 012 0v4.09l3.88-3.88a.996.996 0 111.41 1.41L14.41 10H18.5a1 1 0 010 2h-4.09l3.88 3.88a.996.996 0 11-1.41 1.41L13 13.41v4.09a1 1 0 01-2 0z"/></svg>',
        'Microsoft': '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="1" y="1" width="10" height="10" rx="1" fill="#F25022"/><rect x="13" y="1" width="10" height="10" rx="1" fill="#7FBA00"/><rect x="1" y="13" width="10" height="10" rx="1" fill="#00A4EF"/><rect x="13" y="13" width="10" height="10" rx="1" fill="#FFB900"/></svg>',
        'Mistral AI': '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M4 4h4v4H4zm12 0h4v4h-4zM4 8h4v4H4zm4 0h4v4H8zm4 0h4v4h-4zm4 0h4v4h-4zM8 12h4v4H8zm4 0h4v4h-4zM4 16h4v4H4zm4 0h4v4H8zm4 0h4v4h-4zm4 0h4v4h-4zM4 20h4v4H4zm12 0h4v4h-4z"/></svg>',
        'DeepSeek': '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6" fill="white"/><circle cx="12" cy="12" r="3"/></svg>',
        'Google': '<svg viewBox="0 0 24 24"><path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 01-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" fill="#4285F4"/><path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"/><path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05"/><path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335"/></svg>',
        'Alibaba': '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2L3 7v10l9 5 9-5V7l-9-5zm0 2.18L18.82 7.5 12 10.82 5.18 7.5 12 4.18zM5 9.08l6 3.33v6.51l-6-3.33V9.08zm8 9.84v-6.51l6-3.33v6.51l-6 3.33z"/></svg>',
        'BAAI': '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-2 15l-5-5 1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9z"/></svg>',
        'OpenAI': '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M22.28 9.37a5.88 5.88 0 00-.51-4.85 5.96 5.96 0 00-6.41-2.83A5.88 5.88 0 0010.93.01a5.97 5.97 0 00-5.68 4.13 5.88 5.88 0 00-3.93 2.85 5.97 5.97 0 00.73 6.99 5.88 5.88 0 00.51 4.85 5.96 5.96 0 006.41 2.83 5.88 5.88 0 004.43 1.68 5.97 5.97 0 005.68-4.13 5.88 5.88 0 003.93-2.85 5.97 5.97 0 00-.73-6.99zM13.07 22.1a4.47 4.47 0 01-2.87-1.04l.14-.08 4.77-2.76a.78.78 0 00.39-.67v-6.74l2.02 1.16a.07.07 0 01.04.06v5.58a4.49 4.49 0 01-4.49 4.49zM3.6 18.07a4.47 4.47 0 01-.53-3.01l.14.08 4.77 2.76a.78.78 0 00.78 0l5.83-3.37v2.33a.07.07 0 01-.03.06l-4.83 2.79a4.49 4.49 0 01-6.13-1.64zM2.34 7.9A4.47 4.47 0 014.7 5.93v5.7a.78.78 0 00.39.67l5.83 3.37-2.02 1.16a.07.07 0 01-.07 0L4 14.04A4.49 4.49 0 012.34 7.9zm17.32 4.03l-5.83-3.37 2.02-1.16a.07.07 0 01.07 0l4.83 2.79a4.49 4.49 0 01-.69 8.1v-5.69a.78.78 0 00-.4-.67zm2.01-3.03l-.14-.08-4.77-2.76a.78.78 0 00-.78 0L10.15 9.43V7.1a.07.07 0 01.03-.06l4.83-2.79a4.49 4.49 0 016.66 4.65zM8.97 12.58l-2.02-1.16a.07.07 0 01-.04-.06V5.78a4.49 4.49 0 017.36-3.45l-.14.08-4.77 2.76a.78.78 0 00-.39.67v6.74zm1.1-2.37l2.59-1.5 2.59 1.5v2.99l-2.59 1.5-2.59-1.5v-2.99z"/></svg>',
        'Stability AI': '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 3c1.66 0 3 1.34 3 3s-1.34 3-3 3-3-1.34-3-3 1.34-3 3-3zm0 14.2c-2.5 0-4.71-1.28-6-3.22.03-1.99 4-3.08 6-3.08 1.99 0 5.97 1.09 6 3.08-1.29 1.94-3.5 3.22-6 3.22z"/></svg>',
        'NVIDIA': '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8.94 7.56v-.64c.08 0 .16-.01.24-.01 3.34-.14 5.67 2.92 5.67 2.92s-2.53 3.26-5.22 3.26c-.24 0-.47-.03-.69-.08v-4.56c1.26-.16 1.51.64 2.28 2.09l1.7-1.44s-1.35-1.62-3.52-1.62c-.16 0-.31.01-.46.03V7.56zM8.94 5.3V6.5c-.16.01-.31.03-.46.05V5.33c.15-.02.31-.03.46-.03zm0 7.76v1.18c-.16-.03-.31-.06-.46-.11v-1.2c.15.06.3.1.46.13zm5.97-2.18s-.95 1.32-2.48 2.14c2.2.04 4.32-1.71 4.32-1.71S14.82 7.4 11.18 7.4h-.28c-1.56.04-2.87.62-3.96 1.44v-3.2C8.27 4.76 9.88 4.3 11.6 4.3c4.67 0 7.64 3.72 7.64 3.72s-2.22 2.86-4.33 2.86z"/></svg>',
        'Cohere': '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm3.5 14.5c-1.38 0-2.5-1.12-2.5-2.5h-2c0 1.38-1.12 2.5-2.5 2.5S6 15.38 6 14s1.12-2.5 2.5-2.5c.42 0 .81.1 1.16.29.12-.48.33-.93.62-1.32C9.71 10.17 9.12 10 8.5 10 6.29 10 4.5 11.79 4.5 14s1.79 4 4 4c1.59 0 2.97-.93 3.62-2.27A4.48 4.48 0 0015.5 18c2.21 0 4-1.79 4-4s-1.79-4-4-4c-.62 0-1.21.17-1.78.47.29.39.5.84.62 1.32.35-.19.74-.29 1.16-.29 1.38 0 2.5 1.12 2.5 2.5s-1.12 2.5-2.5 2.5z"/></svg>',
    };
    return icons[provider] || '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-1 17.93c-3.95-.49-7-3.85-7-7.93 0-.62.08-1.21.21-1.79L9 15v1c0 1.1.9 2 2 2v1.93zm6.9-2.54c-.26-.81-1-1.39-1.9-1.39h-1v-3c0-.55-.45-1-1-1H8v-2h2c.55 0 1-.45 1-1V7h2c1.1 0 2-.9 2-2v-.41c2.93 1.19 5 4.06 5 7.41 0 2.08-.8 3.97-2.1 5.39z"/></svg>';
}
