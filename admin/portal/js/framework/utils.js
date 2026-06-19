// ========================================
// Portal Prototype Framework — Utilities
// Shared helper functions
// ========================================

function escapeHtml(str) {
    if (!str) return '';
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function formatDate(dateStr) {
    if (!dateStr) return '—';
    try {
        const d = new Date(dateStr);
        return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
    } catch { return dateStr; }
}

function formatDateTime(dateStr) {
    if (!dateStr) return '—';
    try {
        const d = new Date(dateStr);
        return d.toLocaleString('en-US', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    } catch { return dateStr; }
}

function copyToClipboard(text) {
    navigator.clipboard.writeText(text)
        .then(() => showToast('Copied to clipboard', 'success'))
        .catch(() => showToast('Failed to copy', 'error'));
}

function showToast(message, type = 'info') {
    const container = document.getElementById('toastContainer');
    if (!container) return;
    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    const iconHtml = statusIcon(type);
    toast.innerHTML = `<span class="toast-icon">${iconHtml}</span><span class="toast-message">${escapeHtml(message)}</span>`;
    container.appendChild(toast);
    setTimeout(() => toast.classList.add('toast-visible'), 10);

    const duration = type === 'error' ? 10000 : 6000;
    let dismissTimer = null;
    let hovered = false;

    function scheduleDismiss() {
        dismissTimer = setTimeout(() => {
            if (!hovered) {
                toast.classList.remove('toast-visible');
                setTimeout(() => toast.remove(), 300);
            }
        }, duration);
    }

    toast.addEventListener('mouseenter', () => {
        hovered = true;
        if (dismissTimer) { clearTimeout(dismissTimer); dismissTimer = null; }
    });
    toast.addEventListener('mouseleave', () => {
        hovered = false;
        scheduleDismiss();
    });

    scheduleDismiss();
}

function generateSparkline(data, width = 80, height = 24) {
    if (!data || data.length < 2) return '';
    const max = Math.max(...data);
    const min = Math.min(...data);
    const range = max - min || 1;
    const step = width / (data.length - 1);
    const points = data.map((v, i) => `${i * step},${height - ((v - min) / range) * height}`).join(' ');
    return `<svg width="${width}" height="${height}" class="sparkline"><polyline points="${points}" fill="none" stroke="var(--color-accent)" stroke-width="1.5"/></svg>`;
}

// ========================================
// Reusable Pagination Component
// ========================================

// Registry: stores pagination state per containerId
var _paginationState = {};

/**
 * renderPagination — reusable pagination wrapper.
 *
 * @param {string}   containerId  DOM id of the container element
 * @param {Array}    items        Full array of items (pre-filtered)
 * @param {number}   pageSize     Items per page (default 20)
 * @param {Function} renderFn     Called with (pageSlice, allItems) — must return HTML string
 * @param {Object}   [opts]       Optional overrides:
 *   opts.page          — force a specific page (default: restore from state or 1)
 *   opts.itemLabel     — plural noun for "Showing X-Y of Z <label>" (default "items")
 *   opts.pageSizes     — array of page-size options (default [10, 20, 50, 100])
 *   opts.onPageChange  — global function name string called after page/size change
 */
function renderPagination(containerId, items, pageSize, renderFn, opts) {
    opts = opts || {};
    var pageSizes = opts.pageSizes || [10, 20, 50, 100];
    var itemLabel = opts.itemLabel || 'items';

    // Init or restore state
    if (!_paginationState[containerId]) {
        _paginationState[containerId] = { page: 1, pageSize: pageSize };
    }
    var state = _paginationState[containerId];
    if (opts.page !== undefined) state.page = opts.page;
    if (pageSize && pageSize !== state.pageSize) {
        state.pageSize = pageSize;
    }

    var total = items.length;
    var ps = state.pageSize;
    var totalPages = Math.max(1, Math.ceil(total / ps));
    if (state.page > totalPages) state.page = totalPages;
    if (state.page < 1) state.page = 1;
    var startIdx = (state.page - 1) * ps;
    var pageSlice = items.slice(startIdx, startIdx + ps);

    // Render content
    var contentHtml = renderFn(pageSlice, items);

    // Build pagination controls (only if > 0 items)
    var controlsHtml = '';
    if (total > 0) {
        var showStart = startIdx + 1;
        var showEnd = Math.min(startIdx + ps, total);
        var prevDisabled = state.page <= 1 ? ' disabled' : '';
        var nextDisabled = state.page >= totalPages ? ' disabled' : '';

        // Page size options
        var sizeOpts = '';
        for (var si = 0; si < pageSizes.length; si++) {
            var sv = pageSizes[si];
            sizeOpts += '<option value="' + sv + '"' + (sv === ps ? ' selected' : '') + '>' + sv + '</option>';
        }

        controlsHtml = '<div class="az-pagination">' +
            '<div class="az-pagination-left">' +
                '<span class="az-pagination-showing">Showing ' + showStart + ' - ' + showEnd + ' of ' + total + ' ' + escapeHtml(itemLabel) + '</span>' +
            '</div>' +
            '<div class="az-pagination-right">' +
                '<select class="az-pagination-size" onchange="_paginationChangeSize(\'' + containerId + '\', this.value)" title="Page size">' +
                    sizeOpts +
                '</select>' +
                '<button class="az-pagination-btn"' + prevDisabled + ' onclick="_paginationGoTo(\'' + containerId + '\', ' + (state.page - 1) + ')" title="Previous page">' +
                    cmdIcon('chevronLeft') +
                '</button>' +
                '<span class="az-pagination-info">Page ' + state.page + ' of ' + totalPages + '</span>' +
                '<button class="az-pagination-btn"' + nextDisabled + ' onclick="_paginationGoTo(\'' + containerId + '\', ' + (state.page + 1) + ')" title="Next page">' +
                    cmdIcon('chevronRight') +
                '</button>' +
            '</div>' +
        '</div>';
    }

    // Write to DOM
    var container = document.getElementById(containerId);
    if (container) {
        container.innerHTML = contentHtml + controlsHtml;
    }

    return contentHtml + controlsHtml;
}

// Reset pagination to page 1 (call when filters change)
function paginationReset(containerId) {
    if (_paginationState[containerId]) {
        _paginationState[containerId].page = 1;
    }
}

// Navigate to a specific page
window._paginationGoTo = function(containerId, page) {
    if (!_paginationState[containerId]) return;
    _paginationState[containerId].page = page;
    // Trigger re-render via stored callback
    if (_paginationState[containerId]._rerender) {
        _paginationState[containerId]._rerender();
    }
};

// Change page size
window._paginationChangeSize = function(containerId, newSize) {
    if (!_paginationState[containerId]) return;
    _paginationState[containerId].pageSize = parseInt(newSize, 10);
    _paginationState[containerId].page = 1;
    if (_paginationState[containerId]._rerender) {
        _paginationState[containerId]._rerender();
    }
};

/**
 * setupPagination — bind a re-render callback so page/size changes auto-refresh.
 *
 * @param {string}   containerId
 * @param {Function} rerenderFn  Called with no args; should re-call renderPagination.
 */
function setupPagination(containerId, rerenderFn) {
    if (!_paginationState[containerId]) {
        _paginationState[containerId] = { page: 1, pageSize: 20 };
    }
    _paginationState[containerId]._rerender = rerenderFn;
}
