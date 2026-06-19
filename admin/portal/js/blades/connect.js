(function() {

function renderConnect() {
    var content = document.getElementById('portalContent');
    if (!content) return;

    var hostname = window.location.hostname;
    var copilotDomain = hostname.replace('sandbox-manager.', 'copilot.');
    var sandboxUrl = 'https://' + copilotDomain + '/agents';
    var isLocalhost = (hostname === 'localhost' || hostname === '127.0.0.1' || hostname.match(/^\d+\.\d+\.\d+\.\d+$/));
    var domainNote = isLocalhost
        ? '<div style="margin-top:8px;">' + MessageBanner('Running locally — replace <code>&lt;domain&gt;</code> with your actual gateway domain.', 'info', { html: true }) + '</div>'
        : '';

    function step(num, title, body) {
        return '<div style="display:flex;gap:16px;margin-bottom:20px;background:#fff;border:1px solid #edebe9;border-radius:4px;padding:20px;box-shadow:0 1.6px 3.6px rgba(0,0,0,.1);">' +
            '<div style="flex-shrink:0;width:32px;height:32px;border-radius:50%;background:#0078D4;color:#fff;display:flex;align-items:center;justify-content:center;font-size:14px;font-weight:700;">' + num + '</div>' +
            '<div style="flex:1;">' +
            '<div style="font-size:14px;font-weight:600;color:#323130;margin-bottom:6px;">' + escapeHtml(title) + '</div>' +
            body +
            '</div></div>';
    }

    function code(cmd) {
        return '<div style="position:relative;">' +
            '<pre style="background:#1e1e1e;color:#d4d4d4;padding:12px 16px;border-radius:2px;font-size:12px;font-family:Consolas,monospace;margin:4px 0;overflow-x:auto;">' + escapeHtml(cmd) + '</pre>' +
            '<button class="cmd-btn" style="position:absolute;top:4px;right:4px;font-size:11px;" onclick="copyToClipboard(' + JSON.stringify(cmd) + ')">' + cmdIcon('copy') + ' Copy</button>' +
            '</div>';
    }

    var steps =
        step(1, 'Install GitHub CLI',
            '<p style="font-size:13px;color:#605e5c;margin:0 0 6px;">Install the GitHub CLI using your package manager or download from ' +
            '<a href="https://cli.github.com" target="_blank" style="color:#0078D4;">cli.github.com</a>.</p>' +
            code('winget install GitHub.cli') +
            '<p style="font-size:12px;color:#a19f9d;margin:4px 0 0;">Also available via <code>brew install gh</code>, <code>scoop install gh</code>, or apt.</p>'
        ) +
        step(2, 'Install the Copilot CLI Extension',
            code('gh extension install github/gh-copilot')
        ) +
        step(3, 'Authenticate with GitHub',
            code('gh auth login')
        ) +
        step(4, 'Launch GitHub Copilot (Cloud Mode)',
            '<p style="font-size:13px;color:#605e5c;margin:0 0 6px;">Set the Mission Control base URL to point at this gateway and launch Copilot in cloud/experimental mode:</p>' +
            (isLocalhost
                ? code('COPILOT_MC_BASE_URL=https://copilot.<your-gateway-domain>/agents \\\n  gh copilot --cloud --experimental')
                : code('COPILOT_MC_BASE_URL=' + sandboxUrl + ' \\\n  gh copilot --cloud --experimental')
            ) +
            domainNote
        );

    content.innerHTML = BladeShell({
        title: 'Connect',
        subtitle: 'How to connect to this Copilot sandbox from your local machine.',
        content: '<div style="max-width:720px;">' + steps + '</div>'
    });
}

window.renderConnect = renderConnect;
registerBlade('connect', renderConnect);
})();