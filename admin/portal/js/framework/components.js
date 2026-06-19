// ========================================
// Portal Prototype Framework — Reusable Components
// HTML-string builder functions for Azure Portal UI patterns
// ========================================

// ---- Status Badges ----

function getStatusBadgeHtml(status, label) {
    const text = label || status;
    let cls = 'status-badge ';
    switch ((status || '').toLowerCase()) {
        case 'ready': case 'running': case 'succeeded': case 'loaded': case 'indexed': case 'true':
            cls += 'status-success'; break;
        case 'provisioning': case 'pending': case 'training': case 'indexing':
            cls += 'status-provisioning'; break;
        case 'failed': case 'error': case 'false':
            cls += 'status-failed'; break;
        case 'deleting': case 'updating':
            cls += 'status-warning'; break;
        case 'disabled': case 'n/a':
            cls += 'status-default'; break;
        default:
            // Treat strings containing "..." as provisioning (e.g. "Creating cluster...")
            if ((status || '').includes('...')) { cls += 'status-provisioning'; }
            else { cls += 'status-default'; }
            break;
    }
    return `<span class="${cls}">${escapeHtml(text)}</span>`;
}

function getProvisioningAndStatusBadges(item) {
    let html = '';
    if (item.provisioningState) {
        html += getStatusBadgeHtml(item.provisioningState, item.provisioningState);
    }
    if (item.statusState && item.statusState !== item.provisioningState) {
        html += ' ' + getStatusBadgeHtml(item.statusState, item.statusState);
    }
    return html || getStatusBadgeHtml(item.status || 'Unknown');
}

// ---- Breadcrumbs ----
// getBreadcrumbs() is defined in js/app.js (product-specific)

function renderBreadcrumbs() {
    const crumbs = getBreadcrumbs();
    return crumbs.map((c, i) => {
        if (i < crumbs.length - 1 && c.view) {
            const optsAttr = JSON.stringify(c.opts || {}).replace(/"/g, '&quot;');
            return `<a class="breadcrumb-link" onclick="navigateTo('${c.view}', ${optsAttr})">${escapeHtml(c.label)}</a>`;
        }
        return `<span class="breadcrumb-current">${escapeHtml(c.label)}</span>`;
    }).join('<span class="breadcrumb-sep">/</span>');
}

// ---- Blade Shell ----
// Standard blade shell for child list views and other pages under a manager.
// Command bar renders below the header, left-aligned (matching ResourceListShell pattern).
// Usage: BladeShell({ title, breadcrumbs, badges, commandBar, filterBar, subtitle, errorBanner, content })

function BladeShell({ title, breadcrumbs = true, badges = '', commandBar = '', filterBar = '', subtitle = '', errorBanner = '', content = '' }) {
    return `
        <div class="blade">
            ${breadcrumbs ? `<div class="blade-breadcrumbs">${renderBreadcrumbs()}</div>` : ''}
            <div class="blade-header">
                <div class="blade-header-left">
                    <h1 class="blade-title">${escapeHtml(title)}</h1>
                    ${badges}
                </div>
            </div>
            ${commandBar ? `<div class="command-bar">${commandBar}</div>` : ''}
            ${subtitle ? `<div class="blade-subtitle">${escapeHtml(subtitle)}</div>` : ''}
            ${errorBanner}
            ${filterBar}
            ${content}
        </div>
    `;
}

// ---- Resource List Shell ----
// Full-width blade shell for top-level resource list pages (e.g. managers-list, models-global-list).
// Includes a close button that navigates back to the landing page.
// Usage: ResourceListShell({ title, commandBar, filterBar, content })

function ResourceListShell({ title, commandBar = '', filterBar = '', content = '' }) {
    return `
        <div class="blade blade-fullwidth">
            <div class="blade-breadcrumbs">${renderBreadcrumbs()}</div>
            <div class="blade-header">
                <div class="blade-header-left">
                    <h1 class="blade-title">${escapeHtml(title)}</h1>
                </div>
                <button class="blade-close-btn" onclick="navigateTo('landing')" title="Close">${azIcon(ICONS.close, 'icon-md')}</button>
            </div>
            ${commandBar ? `<div class="command-bar">${commandBar}</div>` : ''}
            ${filterBar}
            ${content}
        </div>
    `;
}

// ---- Resource Overview Shell ----
// Standard shell for resource overview/detail pages (e.g. manager-overview, project-detail, deployment-detail).
// Renders breadcrumbs, header with title + status badges, command bar, error/info banners,
// an optional essentials panel, optional tab bar, and content area.
// Usage: ResourceOverviewShell({ title, badges, commandBar, errorBanner, essentials, tabs, activeTab, onTabSwitch, content })

function ResourceOverviewShell({ title, badges = '', commandBar = '', errorBanner = '', essentials = null, tabs = null, activeTab = '', onTabSwitch = '', content = '' }) {
    let tabBarHtml = '';
    if (tabs && tabs.length > 0) {
        tabBarHtml = `<div class="tab-bar">${tabs.map(t =>
            `<button class="tab-btn ${activeTab === t.id ? 'tab-active' : ''}" onclick="${onTabSwitch}('${t.id}')">${escapeHtml(t.label)}</button>`
        ).join('')}</div>`;
    }
    return `
        <div class="blade">
            <div class="blade-breadcrumbs">${renderBreadcrumbs()}</div>
            <div class="blade-header">
                <div class="blade-header-left">
                    <h1 class="blade-title">${escapeHtml(title)}</h1>
                    ${badges}
                </div>
            </div>
            ${commandBar ? `<div class="command-bar">${commandBar}</div>` : ''}
            ${errorBanner}
            ${essentials ? EssentialsPanel(essentials) : ''}
            ${tabBarHtml}
            ${content}
        </div>
    `;
}

// ---- Command Bar Buttons ----
// Usage: CmdButton({ label, icon, onclick, type })

function CmdButton({ label, icon = '', onclick = '', type = 'default' }) {
    const cls = type === 'primary' ? 'cmd-btn cmd-btn-primary'
              : type === 'danger'  ? 'cmd-btn cmd-btn-danger'
              : 'cmd-btn';
    return `<button class="${cls}" onclick="${escapeHtml(onclick)}">${icon ? cmdIcon(icon) + ' ' : ''}${escapeHtml(label)}</button>`;
}

function CmdSeparator() {
    return `<span class="command-bar-separator"></span>`;
}

// ---- Data Table ----
// Usage: DataTable({ id, columns, rows, emptyText, compact, onRowClick })
// columns: [{ key, label, render?, class? }]
// rows: array of data objects. Each can have _onclick for row click handler.

function DataTable({ id = '', columns = [], rows = [], emptyText = 'No data.', compact = false, onRowClick = null }) {
    if (rows.length === 0) {
        return `<div class="empty-state"><div class="empty-state-text">${escapeHtml(emptyText)}</div></div>`;
    }
    const cls = compact ? 'data-table data-table-compact' : 'data-table';
    return `
        <table class="${cls}"${id ? ` id="${id}"` : ''}>
            <thead><tr>${columns.map(c => `<th>${escapeHtml(c.label)}</th>`).join('')}</tr></thead>
            <tbody>
                ${rows.map(row => {
                    const rowClick = row._onclick || (onRowClick ? onRowClick(row) : '');
                    const rowCls = rowClick ? ' class="data-table-row"' : '';
                    const rowOnclick = rowClick ? ` onclick="${rowClick}"` : '';
                    return `<tr${rowCls}${rowOnclick}>${columns.map(c => {
                        const val = c.render ? c.render(row) : escapeHtml(row[c.key] ?? '');
                        return `<td${c.class ? ` class="${c.class}"` : ''}>${val}</td>`;
                    }).join('')}</tr>`;
                }).join('')}
            </tbody>
        </table>
    `;
}

// ---- Essentials Panel ----
// Usage: EssentialsPanel(items)
// items: [{ label, value, link? }]

function EssentialsPanel(items) {
    const id = 'ess-' + Math.random().toString(36).slice(2, 8);
    return `
        <div class="essentials-panel" id="${id}">
            <div class="essentials-header">
                <button class="essentials-toggle" onclick="document.getElementById('${id}').classList.toggle('essentials-collapsed')" aria-label="Toggle Essentials">
                    <span class="essentials-chevron">${azIcon('fluent/chevron-up.svg', 'icon-sm')}</span>
                    <span class="essentials-heading">Essentials</span>
                </button>
                <div class="essentials-actions">
                    <button class="essentials-action-link" onclick="if(typeof openJsonViewPanel==='function')openJsonViewPanel();else showToast('JSON View not available','info');">${azIcon(ICONS.code, 'icon-sm')} JSON View</button>
                </div>
            </div>
            <div class="essentials-body">
                <div class="essentials-grid">
                    ${items.map(item => `
                    <div class="essentials-item">
                        <div class="essentials-label">${escapeHtml(item.label)}</div>
                        <div class="essentials-value">${item.html || escapeHtml(item.value || '—')}</div>
                    </div>`).join('')}
                </div>
            </div>
        </div>
    `;
}

// ---- KPI Row ----
// Usage: KpiRow(tiles)
// tiles: [{ label, value, sub?, utilBar?, sparkData? }]

function KpiRow(tiles) {
    return `
        <div class="kpi-row">
            ${tiles.map(t => `
            <div class="kpi-tile">
                <div class="kpi-label">${escapeHtml(t.label)}</div>
                <div class="kpi-value">${escapeHtml(String(t.value))}</div>
                ${t.sub ? `<div class="kpi-sub">${escapeHtml(t.sub)}</div>` : ''}
                ${t.utilBar !== undefined ? `<div class="util-bar"><div class="util-bar-fill${t.utilBar > 90 ? ' util-danger' : t.utilBar > 75 ? ' util-warn' : ''}" style="width:${t.utilBar}%"></div></div>` : ''}
                ${t.sparkData ? `<div class="kpi-sparkline">${generateSparkline(t.sparkData)}</div>` : ''}
            </div>`).join('')}
        </div>
    `;
}

// ---- Tab Bar ----
// Usage: TabBar({ tabs, activeKey, onSwitch })
// tabs: [{ key, label }]
// onSwitch: string template with ${key} placeholder, e.g., "switchTab('${key}')"

function TabBar({ tabs, activeKey, onSwitch }) {
    return `
        <div class="tab-bar">
            ${tabs.map(t => {
                const active = t.key === activeKey ? ' tab-active' : '';
                const onclick = onSwitch ? onSwitch.replace('${key}', t.key) : '';
                return `<button class="tab-btn${active}" onclick="${onclick}">${escapeHtml(t.label)}</button>`;
            }).join('')}
        </div>
    `;
}

// ---- Filter Bar ----
// Usage: FilterBar({ searchPlaceholder, searchId, onSearch, selects })

function FilterBar({ searchPlaceholder = 'Filter...', searchId = '', onSearch = '', selects = [] }) {
    return `
        <div class="filter-bar">
            <input type="text" class="filter-input" placeholder="${escapeHtml(searchPlaceholder)}"${searchId ? ` id="${searchId}"` : ''} oninput="${onSearch}">
            ${selects.map(s => `
            <select class="filter-select"${s.onchange ? ` onchange="${s.onchange}"` : ''}>
                ${s.options.map(o => `<option value="${escapeHtml(o.value || '')}"${o.selected ? ' selected' : ''}>${escapeHtml(o.label)}</option>`).join('')}
            </select>`).join('')}
        </div>
    `;
}

// ---- Message Banners (info / warning / error) ----

function MessageBanner(content, type = 'info', { html = false } = {}) {
    const iconHtml = statusIcon(type);
    const cls = type === 'error' ? 'error-banner' : type === 'warning' ? 'warning-banner' : 'info-banner';
    const body = html ? content : escapeHtml(content);
    return `<div class="message-banner ${cls}"><span class="banner-icon">${iconHtml}</span><div class="banner-content">${body}</div></div>`;
}

// Legacy alias
function InfoBanner(message, type = 'info') {
    return MessageBanner(message, type);
}

// ---- Empty State ----

function EmptyState({ icon = statusIcon('info'), title = 'No data', description = '', action = null }) {
    return `
        <div class="empty-state">
            <div class="empty-state-icon">${icon}</div>
            <div class="empty-state-text">${escapeHtml(title)}</div>
            ${description ? `<p class="empty-state-description text-muted">${escapeHtml(description)}</p>` : ''}
            ${action ? `<button class="btn btn-primary" onclick="${escapeHtml(action.onclick)}">${escapeHtml(action.label)}</button>` : ''}
        </div>
    `;
}

// ---- Section Heading ----

function SectionHeading(title, phaseBadge = '') {
    return `<h2 class="section-title">${escapeHtml(title)}${phaseBadge ? ` <span class="phase-badge">${escapeHtml(phaseBadge)}</span>` : ''}</h2>`;
}

// ---- Card Section ----

function CardSection(content, title = '') {
    return `
        <div class="card-section">
            ${title ? SectionHeading(title) : ''}
            ${content}
        </div>
    `;
}

// ---- Utilization Bar (inline) ----

function UtilBarInline(value) {
    if (value <= 0) return '—';
    const warnCls = value > 90 ? ' util-danger' : value > 75 ? ' util-warn' : '';
    return `<span class="util-bar-inline"><span class="util-bar-track"><span class="util-bar-fill${warnCls}" style="width:${value}%"></span></span><span class="util-text">${value}%</span></span>`;
}

// ---- Review Card (wizard) ----

function ReviewCard({ title, items }) {
    return `
        <div class="review-card">
            <h4>${escapeHtml(title)}</h4>
            <div class="review-grid">
                ${items.map(item => `
                <div class="review-item">
                    <span class="review-label">${escapeHtml(item.label)}</span>
                    <span class="review-value">${escapeHtml(item.value)}</span>
                </div>`).join('')}
            </div>
        </div>
    `;
}

// ---- Code Block with Tabs ----

function CodeBlock({ tabs, activeKey, samples, switchFn = 'switchCodeTab', blockId = 'codeBlock' }) {
    return `
        <div class="code-tabs">
            ${tabs.map(t => `<button class="code-tab ${t.key === activeKey ? 'code-tab-active' : ''}" onclick="${switchFn}(this, '${t.key}')">${escapeHtml(t.label)}</button>`).join('')}
        </div>
        <div class="code-block-wrapper">
            <pre class="code-block" id="${blockId}">${escapeHtml(samples[activeKey] || '')}</pre>
            <button class="copy-code-btn" onclick="copyToClipboard(document.getElementById('${blockId}').textContent)">${cmdIcon('copy')} Copy</button>
        </div>
    `;
}

// ---- Wizard Form Row ----

function WizFormRow({ label, required = false, hint = '', infoTip = '', control }) {
    return `
        <div class="wiz-form-row">
            <div class="wiz-form-label">${escapeHtml(label)}${required ? ' <span class="required-star">*</span>' : ''}${infoTip ? ` <span class="info-icon" title="${escapeHtml(infoTip)}">${azIcon('status/info.svg', 'icon-sm', 'info')}</span>` : ''}</div>
            <div class="wiz-form-control">
                ${control}
                ${hint ? `<span class="wiz-form-hint">${escapeHtml(hint)}</span>` : ''}
            </div>
        </div>
    `;
}

// ---- Cost Estimate Box ----

function CostEstimateBox(items, total) {
    return `
        <div class="cost-estimate-box">
            ${items.map(item => `<div class="cost-row"><span>${escapeHtml(item.label)}</span><span>${escapeHtml(item.value)}</span></div>`).join('')}
            <div class="cost-divider"></div>
            <div class="cost-row cost-total"><span>${escapeHtml(total.label)}</span><span>${escapeHtml(total.value)}</span></div>
        </div>
    `;
}

// ---- Intent Cards ----

function IntentCards({ options, selectedId, onSelect }) {
    return `
        <div class="intent-cards">
            ${options.map(opt => `
            <div class="intent-card ${selectedId === opt.id ? 'intent-selected' : ''}" onclick="${onSelect.replace('${id}', opt.id)}">
                <div class="intent-icon">${opt.icon}</div>
                <div class="intent-label">${escapeHtml(opt.label)}</div>
                <div class="intent-desc">${escapeHtml(opt.desc)}</div>
            </div>`).join('')}
        </div>
    `;
}

// ---- Log Viewer ----

function LogViewer({ logs, id = 'logViewer' }) {
    return `
        <div class="log-viewer" id="${id}">
            ${logs.map(l => `
            <div class="log-line" data-level="${l.level}">
                <span class="log-time">${l.timestamp.substring(11, 19)}</span>
                <span class="log-level log-${l.level.toLowerCase()}">${l.level}</span>
                <span class="log-source">[${escapeHtml(l.source)}]</span>
                <span class="log-msg">${escapeHtml(l.message)}</span>
            </div>`).join('')}
        </div>
    `;
}

// ---- Pillbox Filter Bar (Azure Portal style) ----
// Each filter is a pill showing "Label equals value" with a dropdown panel.
// config: Array of { id, label, options: string[], defaultValue: 'all' }
// containerId: id of the wrapper element
// onFilterChange: callback name (string) invoked with (filterId, selectedValue)

let _pillboxFilters = {};

function getPillboxFilterValue(containerId, filterId) {
    var ctx = _pillboxFilters[containerId];
    if (!ctx || !ctx.state) return 'all';
    return ctx.state[filterId] || 'all';
}

function PillboxFilterBar({ filters, containerId, onFilterChange }) {
    _pillboxFilters[containerId] = { filters, onFilterChange, state: {} };
    filters.forEach(f => {
        var saved = null;
        try {
            var raw = localStorage.getItem('aks_pillbox_filter_' + containerId + '_' + f.id);
            if (raw !== null) saved = JSON.parse(raw);
        } catch(e) { /* ignore parse errors */ }
        _pillboxFilters[containerId].state[f.id] = saved !== null ? saved : (f.defaultValue || 'all');
    });

    // If any filter was restored to a non-default value, defer-trigger the callback
    // so the page re-renders with the correct filtered data
    if (onFilterChange) {
        var hasRestored = filters.some(function(f) {
            var val = _pillboxFilters[containerId].state[f.id];
            return val !== (f.defaultValue || 'all');
        });
        if (hasRestored) {
            setTimeout(function() {
                if (typeof window[onFilterChange] === 'function') {
                    var first = filters.find(function(f) {
                        return _pillboxFilters[containerId].state[f.id] !== (f.defaultValue || 'all');
                    });
                    if (first) {
                        window[onFilterChange](first.id, _pillboxFilters[containerId].state[first.id]);
                    }
                }
            }, 0);
        }
    }

    const pills = filters.map(f => {
        const val = _pillboxFilters[containerId].state[f.id];
        const displayText = Array.isArray(val) ? val.length + ' selected' : String(val);
        return `<button class="pillbox-filter" data-filter-id="${f.id}" data-container="${containerId}" onclick="togglePillboxDropdown('${containerId}','${f.id}')">
            <span class="pillbox-label">${escapeHtml(f.label)}</span> <span class="pillbox-op">equals</span> <span class="pillbox-value" id="pillbox-val-${containerId}-${f.id}">${escapeHtml(displayText)}</span>
            <span class="pillbox-dismiss" onclick="event.stopPropagation();resetPillboxFilter('${containerId}','${f.id}')">${azIcon('fluent/dismiss.svg', 'icon-sm', 'clear')}</span>
        </button>`;
    }).join('');

    return `<div class="pillbox-filter-bar" id="${containerId}">
        <div class="pillbox-search-box">
            ${azIcon(ICONS.filter, 'icon-sm', 'Filter', 'pillbox-search-icon')}
            <input type="text" class="pillbox-search-input" placeholder="Filter for any field..." oninput="pillboxSearchTable('${containerId}', this.value)">
        </div>
        ${pills}
        <button class="pillbox-add-filter" onclick="showToast('Additional filters coming soon','info')">+ Add filter</button>
        <div class="pillbox-dropdown" id="pillbox-dd-${containerId}" style="display:none"></div>
    </div>`;
}

function togglePillboxDropdown(containerId, filterId) {
    const dd = document.getElementById('pillbox-dd-' + containerId);
    if (!dd) return;
    const ctx = _pillboxFilters[containerId];
    if (!ctx) return;
    const filter = ctx.filters.find(f => f.id === filterId);
    if (!filter) return;

    // If already showing this filter, close it
    if (dd.style.display !== 'none' && dd.dataset.activeFilter === filterId) {
        dd.style.display = 'none';
        return;
    }

    // Position below the clicked pill
    const pill = document.querySelector(`[data-filter-id="${filterId}"][data-container="${containerId}"]`);
    if (pill) {
        const bar = document.getElementById(containerId);
        const barRect = bar.getBoundingClientRect();
        const pillRect = pill.getBoundingClientRect();
        dd.style.left = (pillRect.left - barRect.left) + 'px';
        dd.style.top = (pillRect.bottom - barRect.top + 4) + 'px';
    }

    const currentVal = ctx.state[filterId] || 'all';
    const isMulti = !!filter.multiSelect;
    const selectedArray = Array.isArray(currentVal) ? currentVal : [];
    const allOptions = ['All', ...(filter.options || [])];
    dd.dataset.activeFilter = filterId;

    const multiActions = isMulti
        ? `<div class="pillbox-dd-multi-actions">
            <a href="#" onclick="event.preventDefault();pillboxSelectAll('${containerId}','${filterId}')" class="pillbox-dd-link">Select all</a>
            <span class="pillbox-dd-sep">|</span>
            <a href="#" onclick="event.preventDefault();pillboxClearAll('${containerId}','${filterId}')" class="pillbox-dd-link">Clear all</a>
           </div>`
        : '';

    dd.innerHTML = `
        <div class="pillbox-dd-header"><strong>${escapeHtml(filter.label)}</strong></div>
        <div class="pillbox-dd-sublabel">Value</div>
        <div class="pillbox-dd-search">
            <input type="text" placeholder="Search values" class="pillbox-dd-input" oninput="filterPillboxOptions(this)">
        </div>
        ${multiActions}
        <div class="pillbox-dd-options">
            ${allOptions.map(opt => {
                const val = opt === 'All' ? 'all' : opt;
                let checked = '';
                if (isMulti) {
                    checked = (currentVal === 'all' && opt === 'All') || (Array.isArray(currentVal) && currentVal.indexOf(val) !== -1) ? 'checked' : '';
                } else {
                    checked = currentVal === val || (currentVal === 'all' && opt === 'All') ? 'checked' : '';
                }
                return `<label class="pillbox-dd-option">
                    <input type="checkbox" ${checked} value="${escapeHtml(val)}" onchange="selectPillboxOption('${containerId}','${filterId}',this)"> ${escapeHtml(opt)}
                </label>`;
            }).join('')}
        </div>
        <div class="pillbox-dd-actions">
            <button class="btn btn-primary btn-sm" onclick="applyPillboxFilter('${containerId}','${filterId}')">Apply</button>
            <button class="btn btn-secondary btn-sm" onclick="closePillboxDropdown('${containerId}')">Cancel</button>
        </div>
    `;
    dd.style.display = 'block';

    // Close when clicking outside
    setTimeout(() => {
        document.addEventListener('click', function _closePillbox(e) {
            if (!dd.contains(e.target) && !e.target.closest(`[data-filter-id="${filterId}"]`)) {
                dd.style.display = 'none';
                document.removeEventListener('click', _closePillbox);
            }
        });
    }, 10);
}

function filterPillboxOptions(input) {
    const q = input.value.toLowerCase();
    const options = input.closest('.pillbox-dropdown').querySelectorAll('.pillbox-dd-option');
    options.forEach(opt => {
        opt.style.display = opt.textContent.toLowerCase().includes(q) ? '' : 'none';
    });
}

function selectPillboxOption(containerId, filterId, checkbox) {
    const ctx = _pillboxFilters[containerId];
    const filter = ctx ? ctx.filters.find(f => f.id === filterId) : null;
    const dd = document.getElementById('pillbox-dd-' + containerId);

    if (filter && filter.multiSelect) {
        // Multi-select: toggling "All" clears others; toggling a value unchecks "All"
        if (checkbox.value === 'all' && checkbox.checked) {
            dd.querySelectorAll('.pillbox-dd-option input[type="checkbox"]').forEach(cb => {
                if (cb !== checkbox) cb.checked = false;
            });
        } else if (checkbox.value !== 'all' && checkbox.checked) {
            const allCb = dd.querySelector('.pillbox-dd-option input[value="all"]');
            if (allCb) allCb.checked = false;
        }
        // If nothing is checked, re-check "All"
        const anyChecked = dd.querySelectorAll('.pillbox-dd-option input:checked');
        if (anyChecked.length === 0) {
            const allCb = dd.querySelector('.pillbox-dd-option input[value="all"]');
            if (allCb) allCb.checked = true;
        }
    } else {
        // Single-select: uncheck others when one is checked (Azure Portal behavior)
        if (checkbox.checked) {
            dd.querySelectorAll('.pillbox-dd-option input[type="checkbox"]').forEach(cb => {
                if (cb !== checkbox) cb.checked = false;
            });
        }
    }
}

function applyPillboxFilter(containerId, filterId) {
    const dd = document.getElementById('pillbox-dd-' + containerId);
    const checked = dd.querySelectorAll('.pillbox-dd-option input:checked');
    const ctx = _pillboxFilters[containerId];
    const filter = ctx ? ctx.filters.find(f => f.id === filterId) : null;
    const isMulti = filter && filter.multiSelect;
    let value = 'all';
    let displayText = 'all';

    if (checked.length === 1) {
        value = checked[0].value;
        displayText = value;
    } else if (checked.length > 1) {
        if (isMulti) {
            const vals = Array.from(checked).map(c => c.value);
            // If "all" is among them, just treat as all
            if (vals.indexOf('all') !== -1) {
                value = 'all';
                displayText = 'all';
            } else {
                value = vals;
                displayText = vals.length + ' selected';
            }
        } else {
            value = Array.from(checked).map(c => c.value).join(', ');
            displayText = value;
        }
    }
    ctx.state[filterId] = value;

    // Persist selection to localStorage
    try { localStorage.setItem('aks_pillbox_filter_' + containerId + '_' + filterId, JSON.stringify(value)); } catch(e) {}

    // Update the pill display text
    const valSpan = document.getElementById(`pillbox-val-${containerId}-${filterId}`);
    if (valSpan) valSpan.textContent = displayText;

    dd.style.display = 'none';

    // Call the filter change callback
    if (ctx.onFilterChange && typeof window[ctx.onFilterChange] === 'function') {
        window[ctx.onFilterChange](filterId, value);
    }
}

function closePillboxDropdown(containerId) {
    const dd = document.getElementById('pillbox-dd-' + containerId);
    if (dd) dd.style.display = 'none';
}

function resetPillboxFilter(containerId, filterId) {
    const ctx = _pillboxFilters[containerId];
    if (!ctx) return;
    ctx.state[filterId] = 'all';
    try { localStorage.removeItem('aks_pillbox_filter_' + containerId + '_' + filterId); } catch(e) {}
    const valSpan = document.getElementById(`pillbox-val-${containerId}-${filterId}`);
    if (valSpan) valSpan.textContent = 'all';
    if (ctx.onFilterChange && typeof window[ctx.onFilterChange] === 'function') {
        window[ctx.onFilterChange](filterId, 'all');
    }
}

// Multi-select helpers for pillbox dropdown
function pillboxSelectAll(containerId, filterId) {
    const dd = document.getElementById('pillbox-dd-' + containerId);
    if (!dd) return;
    dd.querySelectorAll('.pillbox-dd-option input[type="checkbox"]').forEach(cb => {
        cb.checked = (cb.value !== 'all');
    });
    // Uncheck the "All" option since we're selecting specific values
    const allCb = dd.querySelector('.pillbox-dd-option input[value="all"]');
    if (allCb) allCb.checked = false;
}

function pillboxClearAll(containerId, filterId) {
    const dd = document.getElementById('pillbox-dd-' + containerId);
    if (!dd) return;
    dd.querySelectorAll('.pillbox-dd-option input[type="checkbox"]').forEach(cb => {
        cb.checked = (cb.value === 'all');
    });
}

// Reset all filters in a given pillbox container
function resetAllPillboxFilters(containerId) {
    const ctx = _pillboxFilters[containerId];
    if (!ctx) return;
    ctx.filters.forEach(f => {
        ctx.state[f.id] = 'all';
        const valSpan = document.getElementById(`pillbox-val-${containerId}-${f.id}`);
        if (valSpan) valSpan.textContent = 'all';
    });
    if (ctx.onFilterChange && typeof window[ctx.onFilterChange] === 'function') {
        window[ctx.onFilterChange]('_all', 'all');
    }
}

// ---- Pillbox Search (free-text table filter) ----
// Filters the nearest data-table rows by matching the search term against all cell text.
function pillboxSearchTable(containerId, searchTerm) {
    const bar = document.getElementById(containerId);
    if (!bar) return;
    // Find the nearest data-table after the filter bar
    const blade = bar.closest('.blade') || bar.parentElement;
    const table = blade ? blade.querySelector('.data-table') : null;
    if (!table) return;
    const rows = table.querySelectorAll('tbody tr');
    const term = searchTerm.toLowerCase().trim();
    rows.forEach(row => {
        if (!term) {
            row.style.display = '';
            return;
        }
        const text = row.textContent.toLowerCase();
        row.style.display = text.includes(term) ? '' : 'none';
    });
}

// ========================================
// App Registration Picker
// Reusable inline dropdown for selecting an Entra ID app registration.
// Usage:  renderAppRegPicker(pickerId, selectedApp)
//         — returns an HTML string.
// ========================================

const _appRegPickers = {};

/**
 * Render the picker trigger (button / selected state).
 * @param {string} pickerId   Unique DOM id for this picker instance.
 * @param {object|null} selectedApp  Pre-selected app object, or null.
 * @returns {string} HTML string.
 */
function renderAppRegPicker(pickerId, selectedApp) {
    _appRegPickers[pickerId] = _appRegPickers[pickerId] || {};
    if (selectedApp !== undefined) _appRegPickers[pickerId].selectedApp = selectedApp;
    const app = _appRegPickers[pickerId].selectedApp;

    if (app) {
        return `
            <div class="app-reg-picker" id="${pickerId}">
                <div class="app-reg-picker-trigger has-selection" onclick="toggleAppRegDropdown('${pickerId}')">
                    <div class="app-reg-selected-info">
                        <span class="app-reg-selected-name">${escapeHtml(app.displayName)}</span>
                        <span class="app-reg-selected-uri">${escapeHtml(app.appIdUri)}</span>
                    </div>
                    <button class="app-reg-clear" onclick="event.stopPropagation(); clearAppRegPicker('${pickerId}')" title="Clear selection">${azIcon('fluent/dismiss.svg', 'icon-sm', 'clear')}</button>
                </div>
            </div>`;
    }

    return `
        <div class="app-reg-picker" id="${pickerId}">
            <div class="app-reg-picker-trigger" onclick="toggleAppRegDropdown('${pickerId}')">
                <span class="app-reg-picker-placeholder">Select an app registration...</span>
                <span style="color:var(--color-text-secondary);">${azIcon('fluent/chevron-down.svg', 'icon-sm', 'expand')}</span>
            </div>
        </div>`;
}

/** Toggle the dropdown list open/closed. */
function toggleAppRegDropdown(pickerId) {
    const picker = document.getElementById(pickerId);
    if (!picker) return;

    let dd = picker.querySelector('.app-reg-dropdown');
    if (dd) { dd.remove(); return; }

    // Close every other picker dropdown first
    document.querySelectorAll('.app-reg-dropdown').forEach(d => d.remove());

    const apps = SAMPLE_DATA.appRegistrations || [];
    dd = document.createElement('div');
    dd.className = 'app-reg-dropdown';
    dd.innerHTML = `
        <div class="app-reg-search">
            <input type="text" class="form-input" placeholder="Search app registrations..." oninput="filterAppRegDropdown('${pickerId}', this.value)">
        </div>
        <div class="app-reg-list">
            ${apps.map((app, i) => `
                <div class="app-reg-item" data-index="${i}" onclick="selectAppReg('${pickerId}', ${i})">
                    <span class="app-reg-item-name">${escapeHtml(app.displayName)}</span>
                    <span class="app-reg-item-detail">App ID: ${escapeHtml(app.appId)}</span>
                    <span class="app-reg-item-uri">${escapeHtml(app.appIdUri)}</span>
                </div>`).join('')}
            ${apps.length === 0 ? '<div class="app-reg-empty">No app registrations found</div>' : ''}
        </div>
    `;
    picker.appendChild(dd);

    // Auto-focus the search field
    setTimeout(() => dd.querySelector('input')?.focus(), 50);

    // Close on outside click
    const closeHandler = (e) => {
        if (!picker.contains(e.target)) {
            dd.remove();
            document.removeEventListener('click', closeHandler);
        }
    };
    setTimeout(() => document.addEventListener('click', closeHandler), 10);
}

/** Filter the visible rows inside an open dropdown. */
function filterAppRegDropdown(pickerId, query) {
    const picker = document.getElementById(pickerId);
    if (!picker) return;
    const q = query.toLowerCase();
    picker.querySelectorAll('.app-reg-item').forEach(item => {
        item.style.display = item.textContent.toLowerCase().includes(q) ? '' : 'none';
    });
}

/** Select an app registration and re-render the trigger. */
function selectAppReg(pickerId, index) {
    const app = (SAMPLE_DATA.appRegistrations || [])[index];
    if (!app) return;

    _appRegPickers[pickerId] = _appRegPickers[pickerId] || {};
    _appRegPickers[pickerId].selectedApp = app;

    // Re-render trigger in place
    const picker = document.getElementById(pickerId);
    if (picker) {
        const wrapper = document.createElement('div');
        wrapper.innerHTML = renderAppRegPicker(pickerId, app);
        picker.replaceWith(wrapper.firstElementChild);
    }

    // Propagate to wizard state when used inside the create-manager wizard
    if (pickerId === 'wizardAppRegPicker') {
        wizardState.selectedAppRegistration = app;
    }
}

/** Clear the current selection and re-render. */
function clearAppRegPicker(pickerId) {
    _appRegPickers[pickerId] = { selectedApp: null };

    const picker = document.getElementById(pickerId);
    if (picker) {
        const wrapper = document.createElement('div');
        wrapper.innerHTML = renderAppRegPicker(pickerId, null);
        picker.replaceWith(wrapper.firstElementChild);
    }

    if (pickerId === 'wizardAppRegPicker') {
        wizardState.selectedAppRegistration = null;
    }
}

/** Get the currently selected app for a picker, or null. */
function getAppRegPickerSelection(pickerId) {
    return (_appRegPickers[pickerId] || {}).selectedApp || null;
}

// ---- Custom Select (HTML dropdown — screen-capture-safe) ----

/**
 * Renders a custom HTML-based <select> replacement.
 * Options dropdown is rendered in-page (not native OS), so it appears in screen recordings.
 *
 * @param {string} id        Unique ID for this select
 * @param {Array}  options   [{value, label, disabled?}]
 * @param {string} selected  Currently selected value
 * @param {string} onChange  JS expression to run on change — receives the value via `$value`
 * @param {string} [placeholder] Placeholder when nothing selected
 * @returns {string} HTML string
 */
function CustomSelect(id, options, selected, onChange, placeholder) {
    const sel = options.find(o => o.value === selected);
    const displayLabel = sel ? sel.label : (placeholder || 'Select…');
    const displayClass = sel ? '' : ' custom-select-placeholder';
    return `
        <div class="custom-select" id="${id}" onclick="toggleCustomSelect('${id}')">
            <div class="custom-select-trigger${displayClass}">
                <span class="custom-select-label">${escapeHtml(displayLabel)}</span>
                <span class="custom-select-arrow">${cmdIcon('chevronDown')}</span>
            </div>
            <div class="custom-select-menu" id="${id}_menu">
                ${options.map(o => `
                <div class="custom-select-option${o.value === selected ? ' custom-select-selected' : ''}${o.disabled ? ' custom-select-disabled' : ''}"
                     onclick="${o.disabled ? 'event.stopPropagation()' : `event.stopPropagation(); selectCustomOption('${id}', '${o.value.replace(/'/g, "\\'")}', \`${onChange}\`)`}">
                    ${escapeHtml(o.label)}
                    ${o.value === selected ? '<span class="custom-select-check">' + cmdIcon('checkmark') + '</span>' : ''}
                </div>`).join('')}
            </div>
        </div>`;
}

function toggleCustomSelect(id) {
    const el = document.getElementById(id);
    if (!el) return;
    // Close all other open custom selects first
    document.querySelectorAll('.custom-select.open').forEach(s => {
        if (s.id !== id) s.classList.remove('open');
    });
    el.classList.toggle('open');
}

function selectCustomOption(id, value, onChangeExpr) {
    const el = document.getElementById(id);
    if (el) el.classList.remove('open');
    // TODO: Security — replace new Function() with a safe callback registry to eliminate eval-like execution
    const code = onChangeExpr.replace(/\$value/g, `'${value.replace(/'/g, "\\'")}'`);
    new Function(code)();
}

// Close custom selects when clicking outside
document.addEventListener('click', function(e) {
    if (!e.target.closest('.custom-select')) {
        document.querySelectorAll('.custom-select.open').forEach(s => s.classList.remove('open'));
    }
});
