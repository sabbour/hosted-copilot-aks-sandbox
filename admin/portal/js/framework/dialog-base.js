// ========================================
// Dialog Base — Shared dialog infrastructure
// ========================================

function openDialog(html) {
    const overlay = document.getElementById('dialogOverlay');
    if (!overlay) return;
    overlay.innerHTML = html;
    overlay.style.display = 'flex';
}

function closeDialog() {
    const overlay = document.getElementById('dialogOverlay');
    if (overlay) {
        overlay.style.display = 'none';
        overlay.innerHTML = '';
    }
}

// Higher-level dialog API: showDialog({ title, content, primaryLabel, onPrimary, secondaryLabel, onSecondary })
// Builds a standard Azure Portal dialog from an options object.
function showDialog(opts) {
    if (!opts) return;
    var title = opts.title || '';
    var content = opts.content || '';
    var primaryLabel = opts.primaryLabel || 'OK';
    var secondaryLabel = opts.secondaryLabel || '';

    // Store callbacks on window so onclick strings can reference them
    window._dialogOnPrimary = function() {
        if (typeof opts.onPrimary === 'function') opts.onPrimary();
    };
    window._dialogOnSecondary = function() {
        if (typeof opts.onSecondary === 'function') opts.onSecondary();
    };

    var html =
        '<div class="dialog" style="max-width:520px;">' +
            '<div class="dialog-header"><h3>' + escapeHtml(title) + '</h3></div>' +
            '<div class="dialog-body">' + content + '</div>' +
            '<div class="dialog-footer">' +
                (secondaryLabel ? '<button class="btn" onclick="_dialogOnSecondary()">' + escapeHtml(secondaryLabel) + '</button>' : '') +
                '<button class="btn btn-primary" onclick="_dialogOnPrimary()">' + escapeHtml(primaryLabel) + '</button>' +
            '</div>' +
        '</div>';

    openDialog(html);
}
