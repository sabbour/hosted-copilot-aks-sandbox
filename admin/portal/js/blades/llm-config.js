(function () {
'use strict';

// ── State ────────────────────────────────────────────────────────────────────
var _saved   = null;   // last-saved config from server
var _draft   = null;   // in-flight edits (deep clone of _saved + user changes)
var _dirty   = false;
var _testing = false;
var _renderGen = 0;    // incremented on each renderLlmConfig() call; guards stale fetch callbacks

// ── Helpers ──────────────────────────────────────────────────────────────────
function _deepClone(o) { return JSON.parse(JSON.stringify(o)); }

function _defaultDraft() {
    return {
        source: 'github-copilot',
        foundry: {
            type: 'openai', baseUrl: '', model: '',
            apiKey: '', bearerToken: '', wireApi: 'responses', azureApiVersion: '2024-10-21',
            apiKeySet: false, bearerTokenSet: false,
        },
        aksAiManager: {
            subscriptionId: '', resourceGroup: '', aiManagerName: '',
            namespaceName: '', endpoint: '', model: '',
            apiKeySet: false,
        },
    };
}

function _field(id)   { var e = document.getElementById(id); return e ? e.value.trim() : ''; }
function _checked(id) { var e = document.getElementById(id); return e ? e.checked : false; }

function _setDirty(v) {
    _dirty = v;
    var save = document.getElementById('llmSaveBtn');
    var disc = document.getElementById('llmDiscardBtn');
    if (save) save.disabled = !v;
    if (disc) disc.disabled = !v;
}

function _providerLabel(src) {
    return src === 'foundry' ? 'Microsoft Foundry' : src === 'aks-ai-manager' ? 'AKS AI Manager' : 'GitHub Copilot';
}

// ── Main render ──────────────────────────────────────────────────────────────
function renderLlmConfig() {
    var content = document.getElementById('portalContent');
    if (!content) return;

    var gen = ++_renderGen;   // any callback with a stale gen is dropped

    content.innerHTML = BladeShell({
        title: 'Model Source',
        subtitle: 'Configure which AI model provider Copilot sessions use. Changes apply to new sessions only.',
        commandBar:
            '<button id="llmSaveBtn" class="cmd-btn cmd-btn-primary" onclick="_llmSave()" disabled>' + cmdIcon('save') + ' Save</button>' +
            '<button id="llmDiscardBtn" class="cmd-btn" onclick="_llmDiscard()" disabled>' + cmdIcon('undo') + ' Discard</button>',
        content: '<div style="padding:20px;color:var(--color-text-secondary);">Loading…</div>',
    });

    fetch('/api/llm-config')
        .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
        .then(function (data) {
            if (gen !== _renderGen) return;  // user navigated away — discard
            _saved = data;
            _draft = _deepClone(data);
            _dirty = false;
            _renderForm(gen);
        })
        .catch(function (err) {
            if (gen !== _renderGen) return;
            var content2 = document.getElementById('portalContent');
            if (content2) content2.innerHTML = BladeShell({
                title: 'Model Source',
                subtitle: 'Configure which AI model provider Copilot sessions use. Changes apply to new sessions only.',
                content: MessageBanner('Failed to load model source configuration: ' + escapeHtml(err.message), 'error', { html: true }),
            });
        });
}

function _renderForm(gen) {
    if (gen === undefined) gen = _renderGen;
    if (gen !== _renderGen) return;  // stale — another blade has taken over
    var content = document.getElementById('portalContent');
    if (!content) return;

    var src = _draft.source;

    // ── Provider picker cards ─────────────────────────────────────────────
    // iconSpec: local path (prefixed azure/icons/), https:// URL, or 'copilot' for inline SVG
    function card(id, iconSpec, title, desc) {
        var active = src === id;
        var isExternal = iconSpec.indexOf('http') === 0;
        var bgColor = active ? '#0078D4' : '#f3f2f1';
        var imgStyle = 'width:22px;height:22px;';
        // Don't invert external logos (they have their own colors)
        if (!isExternal) imgStyle += active ? 'filter:brightness(0) invert(1);' : '';
        var imgSrc = isExternal ? iconSpec : 'azure/icons/' + iconSpec;
        var iconHtml = '<img src="' + imgSrc + '" style="' + imgStyle + '" draggable="false">';

        return '<div onclick="_llmSelectSource(\'' + id + '\')" style="' +
            'flex:1;min-width:180px;max-width:260px;border:2px solid ' + (active ? '#0078D4' : '#edebe9') + ';' +
            'border-radius:4px;padding:16px 18px;cursor:pointer;background:' + (active ? '#f0f6ff' : '#fff') + ';' +
            'transition:border-color .12s,background .12s;user-select:none;">' +
            '<div style="display:flex;align-items:center;gap:10px;margin-bottom:8px;">' +
            '<div style="width:36px;height:36px;border-radius:4px;background:' + bgColor + ';' +
            'display:flex;align-items:center;justify-content:center;overflow:hidden;">' +
            iconHtml + '</div>' +
            '<span style="font-size:13px;font-weight:' + (active ? '600' : '400') + ';color:' + (active ? '#0078D4' : '#323130') + ';">' + title + '</span></div>' +
            '<div style="font-size:12px;color:#605e5c;line-height:1.4;">' + desc + '</div>' +
            (active ? '<div style="margin-top:10px;font-size:11px;color:#0078D4;font-weight:600;">● Active</div>' :
                       '<div style="margin-top:10px;font-size:11px;color:#a19f9d;">○ Click to select</div>') +
            '</div>';
    }

    var pickerHtml =
        '<div style="margin-bottom:24px;">' +
        '<div style="font-size:13px;font-weight:600;margin-bottom:12px;">Model Provider</div>' +
        '<div style="display:flex;gap:12px;flex-wrap:wrap;">' +
        card('github-copilot',
            'general/github-mark.svg',
            'GitHub Copilot',
            'Default. Uses the session user\'s GitHub Copilot subscription.') +
        card('foundry',
            'https://ai.azure.com/assets/aistudio-af17733a.svg',
            'Microsoft Foundry',
            'Connect to any Azure AI Foundry or OpenAI-compatible endpoint.') +
        card('aks-ai-manager',
            'fluent/brain-circuit.svg',
            'AKS AI Manager',
            'AKS-managed model namespace. Select from your subscription. (Preview)') +
        '</div></div>';


    var configHtml = '';
    if (src === 'github-copilot') {
        configHtml = _renderGitHubCopilotInfo();
    } else if (src === 'foundry') {
        configHtml = _renderFoundryForm();
    } else if (src === 'aks-ai-manager') {
        configHtml = _renderAksAiManagerForm();
    }

    var formHtml = '<div style="padding:16px 20px;">' + pickerHtml + configHtml + '</div>';

    content.innerHTML = BladeShell({
        title: 'Model Source',
        subtitle: 'Configure which AI model provider Copilot sessions use. Changes apply to new sessions only.',
        commandBar:
            '<button id="llmSaveBtn" class="cmd-btn cmd-btn-primary" onclick="_llmSave()" ' + (_dirty ? '' : 'disabled') + '>' + cmdIcon('save') + ' Save</button>' +
            '<button id="llmDiscardBtn" class="cmd-btn" onclick="_llmDiscard()" ' + (_dirty ? '' : 'disabled') + '>' + cmdIcon('undo') + ' Discard</button>',
        content: formHtml,
    });
}

// ── GitHub Copilot info panel ─────────────────────────────────────────────────
function _renderGitHubCopilotInfo() {
    var savedSrc = _saved && _saved.source;
    var isActive = savedSrc === 'github-copilot';
    return '<div style="background:#f0f6ff;border:1px solid #c7e0f4;border-radius:4px;padding:16px 20px;">' +
        '<div style="display:flex;gap:12px;align-items:flex-start;">' +
        '<img src="azure/icons/status/info.svg" style="width:18px;height:18px;margin-top:1px;flex-shrink:0;" draggable="false">' +
        '<div>' +
        '<div style="font-size:13px;font-weight:600;margin-bottom:4px;">No configuration required</div>' +
        '<div style="font-size:13px;color:#323130;line-height:1.5;">Each Copilot session will use the connecting user\'s GitHub Copilot subscription to access models. ' +
        'The available models are determined by the user\'s plan.</div>' +
        (isActive
            ? '<div style="margin-top:12px;display:inline-flex;align-items:center;gap:6px;background:#dff6dd;border:1px solid #a9d5a9;border-radius:2px;padding:4px 10px;font-size:12px;color:#1a7c1a;">' +
              '<img src="azure/icons/status/success.svg" style="width:14px;height:14px;" draggable="false"> Currently active</div>'
            : '') +
        '</div></div></div>';
}

// ── Foundry config form ───────────────────────────────────────────────────────
function _renderFoundryForm() {
    var f = _draft.foundry || {};

    function typeOpt(val, lbl) {
        return '<option value="' + val + '"' + (f.type === val ? ' selected' : '') + '>' + lbl + '</option>';
    }
    function wireOpt(val, lbl) {
        return '<option value="' + val + '"' + (f.wireApi === val ? ' selected' : '') + '>' + lbl + '</option>';
    }

    return '<div>' +
        '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;">' +
        '<div style="font-size:13px;font-weight:600;">Microsoft Foundry / OpenAI-compatible Configuration</div>' +
        '<button class="cmd-btn" onclick="_llmFoundryBrowse()">' +
        '<img src="https://ai.azure.com/assets/aistudio-af17733a.svg" style="width:14px;height:14px;vertical-align:middle;margin-right:4px;" draggable="false">' +
        ' Browse Azure resources</button>' +
        '</div>' +

        // Info callout
        '<div style="background:#fff4ce;border:1px solid #f0e0a0;border-radius:4px;padding:10px 14px;margin-bottom:16px;font-size:12px;color:#605e5c;">' +
        'Credentials are stored in-memory only and lost on shim restart. ' +
        'Set <code>FOUNDRY_BASE_URL</code>, <code>FOUNDRY_API_KEY</code>, and <code>FOUNDRY_MODEL</code> environment variables for persistence.' +
        '</div>' +

        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;">' +

        // Provider type
        _formGroup('Provider type', 'llm-foundry-type',
            '<select id="llm-foundry-type" onchange="_llmFoundryChange()" style="' + _inputStyle() + '">' +
            typeOpt('openai',     'OpenAI / OpenAI-compatible (Azure AI Foundry, Ollama, vLLM…)') +
            typeOpt('azure',      'Azure OpenAI (native — *.openai.azure.com host only)') +
            typeOpt('anthropic',  'Anthropic') +
            '</select>',
            'full') +

        // Base URL
        _formGroup('Endpoint base URL *', 'llm-foundry-baseUrl',
            '<input id="llm-foundry-baseUrl" type="url" value="' + escapeHtml(f.baseUrl || '') + '" ' +
            'placeholder="https://your-resource.services.ai.azure.com/openai/v1/" ' +
            'onchange="_llmFoundryChange()" style="' + _inputStyle() + '">', 'full') +

        // Model / Deployment
        _formGroup('Model / Deployment name *', 'llm-foundry-model',
            '<input id="llm-foundry-model" type="text" value="' + escapeHtml(f.model || '') + '" ' +
            'placeholder="gpt-4o" onchange="_llmFoundryChange()" style="' + _inputStyle() + '">',
            'half') +

        // Wire API
        _formGroup('Wire API', 'llm-foundry-wireApi',
            '<select id="llm-foundry-wireApi" onchange="_llmFoundryChange()" style="' + _inputStyle() + '">' +
            wireOpt('responses',   'responses — multi-turn state, tool namespacing, reasoning (GPT-4o+)') +
            wireOpt('completions', 'completions — broad compatibility (Chat Completions API)') +
            '</select>', 'half') +

        // API Key
        _formGroup('API key', 'llm-foundry-apiKey',
            '<input id="llm-foundry-apiKey" type="password" ' +
            'placeholder="' + (f.apiKeySet ? '(set — leave blank to keep)' : 'sk-…') + '" ' +
            'onchange="_llmFoundryChange()" style="' + _inputStyle() + '">', 'half') +

        // Bearer token (alternative auth)
        _formGroup('Bearer token <span style="font-size:11px;font-weight:400;">(alternative to API key)</span>', 'llm-foundry-bearerToken',
            '<input id="llm-foundry-bearerToken" type="password" ' +
            'placeholder="' + (f.bearerTokenSet ? '(set — leave blank to keep)' : 'optional') + '" ' +
            'onchange="_llmFoundryChange()" style="' + _inputStyle() + '">', 'half') +

        // Azure API version (shown for azure type)
        (f.type === 'azure'
            ? _formGroup('Azure API version', 'llm-foundry-azureApiVersion',
                '<input id="llm-foundry-azureApiVersion" type="text" value="' + escapeHtml(f.azureApiVersion || '2024-10-21') + '" ' +
                'onchange="_llmFoundryChange()" style="' + _inputStyle() + '">', 'half')
            : '') +

        '</div>' +

        // Test connection
        '<div style="margin-top:16px;display:flex;align-items:center;gap:10px;">' +
        '<button class="cmd-btn" onclick="_llmTestFoundry()" id="llmTestBtn">' + cmdIcon('play') + ' Test Connection</button>' +
        '<span id="llmTestResult" style="font-size:12px;"></span>' +
        '</div>' +

        // SDK snippet
        _sdkSnippet() +
        '</div>';
}

function _sdkSnippet() {
    var f = _draft.foundry || {};
    var snippet = 'const session = await client.createSession({\n' +
        '    model: "' + (f.model || 'YOUR_DEPLOYMENT') + '",\n' +
        '    provider: {\n' +
        '        type: "' + (f.type || 'openai') + '",\n' +
        '        baseUrl: "' + (f.baseUrl || 'YOUR_ENDPOINT') + '",\n' +
        (f.type === 'azure' ? '        azure: { apiVersion: "' + f.azureApiVersion + '" },\n' : '') +
        '        wireApi: "' + (f.wireApi || 'responses') + '",\n' +
        '        apiKey: process.env.FOUNDRY_API_KEY,\n' +
        '    },\n' +
        '});';

    return '<details style="margin-top:16px;" open>' +
        '<summary style="font-size:12px;font-weight:600;cursor:pointer;color:#0078D4;user-select:none;">SDK equivalent (TypeScript)</summary>' +
        '<pre style="background:#1e1e1e;color:#d4d4d4;padding:14px;border-radius:4px;margin-top:8px;font-size:12px;overflow-x:auto;white-space:pre;">' +
        escapeHtml(snippet) + '</pre></details>';
}

// ── AKS AI Manager form ───────────────────────────────────────────────────────
function _renderAksAiManagerForm() {
    var a = _draft.aksAiManager || {};
    var hasResource = !!(a.subscriptionId && a.resourceGroup && a.aiManagerName);

    var pickerSection = hasResource
        ? _aimResourceSummary(a)
        : _aimPickerCta();

    return '<div>' +
        '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;">' +
        '<div style="font-size:13px;font-weight:600;">AKS AI Manager Configuration</div>' +
        '<button class="cmd-btn" onclick="_llmAimOpenPicker()">' + cmdIcon('search') + ' Select resource</button>' +
        '</div>' +

        '<div style="background:#fde7e9;border:1px solid #f3cecc;border-radius:4px;padding:10px 14px;margin-bottom:16px;font-size:12px;color:#a4262c;">' +
        '<strong>Preview feature</strong> — AI Manager for AKS (api-version 2026-05-02-preview) is not yet publicly available. ' +
        'The resource picker makes a best-effort ARM call and falls back to manual entry if the API is unavailable.' +
        '</div>' +

        pickerSection +

        // Endpoint + key always editable
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-top:16px;">' +

        _formGroup('Gateway endpoint *', 'llm-aim-endpoint',
            '<input id="llm-aim-endpoint" type="url" value="' + escapeHtml(a.endpoint || '') + '" ' +
            'placeholder="https://my-namespace.cluster.region.aksapp.io/v1" onchange="_llmAimChange()" style="' + _inputStyle() + '">', 'full') +

        _formGroup('Model name', 'llm-aim-model',
            '<input id="llm-aim-model" type="text" value="' + escapeHtml(a.model || '') + '" ' +
            'placeholder="gpt-4o" onchange="_llmAimChange()" style="' + _inputStyle() + '">', 'half') +

        _formGroup('API key (from listAccessKeys)', 'llm-aim-apiKey',
            '<input id="llm-aim-apiKey" type="password" ' +
            'placeholder="' + (a.apiKeySet ? '(set — leave blank to keep)' : 'primary key…') + '" ' +
            'onchange="_llmAimChange()" style="' + _inputStyle() + '">', 'half') +

        '</div></div>';
}

function _aimPickerCta() {
    return '<div style="border:2px dashed #c8c6c4;border-radius:4px;padding:24px;text-align:center;color:#605e5c;">' +
        '<div style="font-size:28px;margin-bottom:8px;">🔍</div>' +
        '<div style="font-size:13px;font-weight:600;margin-bottom:4px;">No AI Manager selected</div>' +
        '<div style="font-size:12px;margin-bottom:16px;">Browse your Azure subscription to select an AI Manager resource.</div>' +
        '<button class="cmd-btn cmd-btn-primary" onclick="_llmAimOpenPicker()">' + cmdIcon('search') + ' Select from subscription</button>' +
        '</div>';
}

function _aimResourceSummary(a) {
    return '<div style="background:#f0f6ff;border:1px solid #c7e0f4;border-radius:4px;padding:12px 16px;">' +
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;font-size:12px;">' +
        '<div><span style="color:#605e5c;">Subscription:</span> <span style="font-weight:500;">' + escapeHtml(a.subscriptionId || '—') + '</span></div>' +
        '<div><span style="color:#605e5c;">Resource group:</span> <span style="font-weight:500;">' + escapeHtml(a.resourceGroup || '—') + '</span></div>' +
        '<div><span style="color:#605e5c;">AI Manager:</span> <span style="font-weight:500;">' + escapeHtml(a.aiManagerName || '—') + '</span></div>' +
        '<div><span style="color:#605e5c;">Namespace:</span> <span style="font-weight:500;">' + escapeHtml(a.namespaceName || '—') + '</span></div>' +
        '</div>' +
        '<button class="cmd-btn" onclick="_llmAimOpenPicker()" style="margin-top:10px;font-size:11px;">' + cmdIcon('edit') + ' Change resource</button>' +
        '</div>';
}

// ── Form helpers ─────────────────────────────────────────────────────────────
function _inputStyle() {
    return 'width:100%;font-family:inherit;font-size:13px;padding:5px 8px;' +
           'border:1px solid #8a8886;border-radius:2px;box-sizing:border-box;';
}

function _formGroup(label, id, inputHtml, span) {
    var col = span === 'full' ? 'grid-column:1/-1;' : '';
    return '<div style="' + col + '">' +
        '<label for="' + id + '" style="display:block;font-size:12px;font-weight:600;color:#323130;margin-bottom:4px;">' + label + '</label>' +
        inputHtml + '</div>';
}

// ── Change handlers (collect form → _draft) ───────────────────────────────────
window._llmSelectSource = function (src) {
    if (!_draft) return;
    _draft.source = src;
    _setDirty(true);
    _renderForm();
};

window._llmFoundryChange = function () {
    if (!_draft) return;
    _draft.foundry.type            = _field('llm-foundry-type');
    _draft.foundry.baseUrl         = _field('llm-foundry-baseUrl');
    _draft.foundry.model           = _field('llm-foundry-model');
    _draft.foundry.wireApi         = _field('llm-foundry-wireApi');
    _draft.foundry.azureApiVersion = _field('llm-foundry-azureApiVersion');
    // Only update secrets if user typed something
    var apiKey = _field('llm-foundry-apiKey');
    if (apiKey) _draft.foundry.apiKey = apiKey;
    var bt = _field('llm-foundry-bearerToken');
    if (bt) _draft.foundry.bearerToken = bt;
    _setDirty(true);
    // Re-render snippet live
    var snip = document.querySelector('pre');
    if (snip) {
        var f = _draft.foundry;
        snip.textContent = 'const session = await client.createSession({\n' +
            '    model: "' + (f.model || 'YOUR_DEPLOYMENT') + '",\n' +
            '    provider: {\n' +
            '        type: "' + (f.type || 'openai') + '",\n' +
            '        baseUrl: "' + (f.baseUrl || 'YOUR_ENDPOINT') + '",\n' +
            (f.type === 'azure' ? '        azure: { apiVersion: "' + f.azureApiVersion + '" },\n' : '') +
            '        wireApi: "' + (f.wireApi || 'responses') + '",\n' +
            '        apiKey: process.env.FOUNDRY_API_KEY,\n' +
            '    },\n' +
            '});';
    }
};

window._llmAimChange = function () {
    if (!_draft) return;
    _draft.aksAiManager.endpoint = _field('llm-aim-endpoint');
    _draft.aksAiManager.model    = _field('llm-aim-model');
    var k = _field('llm-aim-apiKey');
    if (k) _draft.aksAiManager.apiKey = k;
    _setDirty(true);
};

// ── ARM client factory ────────────────────────────────────────────────────────
function _makeArmClient() {
    return window.createAzureApiClient({
        getToken: function () { return window.sandboxGetArmToken(); },
    });
}

function _armSubOptions(subs, selectedId) {
    return subs.map(function (s) {
        var sel = s.subscriptionId === selectedId ? ' selected' : '';
        return '<option value="' + escapeHtml(s.subscriptionId) + '"' + sel + '>' +
            escapeHtml(s.displayName) + ' (' + escapeHtml(s.subscriptionId) + ')</option>';
    }).join('');
}

// ── Microsoft Foundry — Browse Azure resources ─────────────────────────────
window._llmFoundryBrowse = async function () {
    openPanel(function (container) {
        container.innerHTML =
            '<div style="padding:20px 24px 8px;display:flex;align-items:center;justify-content:space-between;">' +
            '<div style="font-size:16px;font-weight:600;">Browse Azure AI resources</div>' +
            '<button onclick="closePanel()" style="background:none;border:none;cursor:pointer;font-size:18px;color:#605e5c;">✕</button>' +
            '</div>' +
            '<div style="padding:0 24px 24px;" id="foundryPickerBody">' +
            '<div style="color:#605e5c;font-size:13px;padding:20px 0;">Loading subscriptions…</div>' +
            '</div>';

        var body = function () { return document.getElementById('foundryPickerBody'); };

        _makeArmClient().listSubscriptions()
            .then(function (subs) {
                if (!body()) return;
                if (!subs.length) {
                    body().innerHTML = '<div style="color:#a4262c;font-size:13px;">No subscriptions found. Ensure you are signed in with an Azure account.</div>';
                    return;
                }
                body().innerHTML =
                    '<div style="margin-bottom:16px;">' +
                    '<label style="display:block;font-size:12px;font-weight:600;margin-bottom:4px;">Subscription</label>' +
                    '<select id="foundrySubPicker" style="' + _inputStyle() + 'width:100%;" onchange="_llmFoundryLoadResources()">' +
                    '<option value="">— select a subscription —</option>' +
                    _armSubOptions(subs, _draft.foundry && _draft.foundry._subscriptionId) +
                    '</select></div>' +
                    '<div id="foundryResourceList"><div style="color:#a19f9d;font-size:12px;">Select a subscription to load resources.</div></div>';
            })
            .catch(function (e) {
                if (!body()) return;
                body().innerHTML = '<div style="color:#a4262c;font-size:13px;">Failed to load subscriptions: ' + escapeHtml(e.message) +
                    '<br><br>Ensure you are signed in with an Azure account (Sign In button, top right).</div>';
            });
    });
};

window._llmFoundryLoadResources = async function () {
    var sel = document.getElementById('foundrySubPicker');
    var subId = sel && sel.value;
    if (!subId) return;
    var listEl = document.getElementById('foundryResourceList');
    if (listEl) listEl.innerHTML = '<div style="color:#605e5c;font-size:13px;">Loading AI resources…</div>';

    try {
        var arm = _makeArmClient();
        // List CognitiveServices/accounts — covers AIServices + OpenAI kinds
        var resources = await arm.fetchAllPages(
            'https://management.azure.com/subscriptions/' + encodeURIComponent(subId) +
            '/providers/Microsoft.CognitiveServices/accounts?api-version=2024-10-01'
        );
        var aiKinds = { AIServices: true, OpenAI: true };
        var filtered = resources.filter(function (r) { return aiKinds[r.kind]; });

        if (!listEl) return;
        if (!filtered.length) {
            listEl.innerHTML = '<div style="color:#605e5c;font-size:12px;">No Azure AI resources found in this subscription. ' +
                'Create an AI Services resource in the <a href="https://portal.azure.com" target="_blank" style="color:#0078D4;">Azure Portal</a>.</div>';
            return;
        }

        var rows = filtered.map(function (r) {
            var endpoint = (r.properties && r.properties.endpoint) || '';
            var rg = (r.id || '').split('/')[4] || '';
            return '<tr style="cursor:pointer;" onclick="_llmFoundrySelectResource(' +
                JSON.stringify(JSON.stringify({ name: r.name, rg: rg, kind: r.kind, endpoint: endpoint, subId: subId })) + ')">' +
                '<td style="padding:8px 12px;border-bottom:1px solid #f3f2f1;">' + escapeHtml(r.name) + '</td>' +
                '<td style="padding:8px 12px;border-bottom:1px solid #f3f2f1;color:#605e5c;">' + escapeHtml(r.kind) + '</td>' +
                '<td style="padding:8px 12px;border-bottom:1px solid #f3f2f1;color:#605e5c;">' + escapeHtml((r.location || '').replace(/([a-z])([A-Z])/g,'$1 $2')) + '</td>' +
                '<td style="padding:8px 12px;border-bottom:1px solid #f3f2f1;color:#605e5c;font-size:11px;max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + escapeHtml(endpoint) + '</td>' +
                '</tr>';
        }).join('');

        listEl.innerHTML =
            '<table style="width:100%;border-collapse:collapse;font-size:13px;">' +
            '<thead><tr style="background:#f3f2f1;">' +
            '<th style="text-align:left;padding:6px 12px;font-size:11px;font-weight:600;color:#605e5c;">Name</th>' +
            '<th style="text-align:left;padding:6px 12px;font-size:11px;font-weight:600;color:#605e5c;">Kind</th>' +
            '<th style="text-align:left;padding:6px 12px;font-size:11px;font-weight:600;color:#605e5c;">Location</th>' +
            '<th style="text-align:left;padding:6px 12px;font-size:11px;font-weight:600;color:#605e5c;">Endpoint</th>' +
            '</tr></thead><tbody>' + rows + '</tbody></table>' +
            '<div style="margin-top:8px;font-size:11px;color:#a19f9d;">Click a row to use that resource.</div>';
    } catch (e) {
        if (listEl) listEl.innerHTML = '<div style="color:#a4262c;font-size:12px;">Failed to load resources: ' + escapeHtml(e.message) + '</div>';
    }
};

window._llmFoundrySelectResource = function (jsonStr) {
    try {
        var r = JSON.parse(jsonStr);
        // Build the OpenAI-compatible base URL
        var baseUrl = r.endpoint
            ? (r.endpoint.replace(/\/$/, '') + (r.kind === 'AIServices' ? '/openai/v1/' : '/openai/v1/'))
            : '';
        _draft.foundry.baseUrl = baseUrl;
        _draft.foundry._subscriptionId = r.subId;
        _draft.foundry.type = 'openai';
        _setDirty(true);
        closePanel();
        _renderForm();
        showToast('Resource selected: ' + r.name, 'success');
    } catch (e) {
        showToast('Failed to apply selection', 'error');
    }
};

// ── AKS AI Manager — resource picker ─────────────────────────────────────────
window._llmAimOpenPicker = async function () {
    openPanel(function (container) {
        container.innerHTML =
            '<div style="padding:20px 24px 8px;display:flex;align-items:center;justify-content:space-between;">' +
            '<div style="font-size:16px;font-weight:600;">Select AI Manager resource</div>' +
            '<button onclick="closePanel()" style="background:none;border:none;cursor:pointer;font-size:18px;color:#605e5c;">✕</button>' +
            '</div>' +
            '<div style="padding:0 24px 24px;" id="aimPickerBody">' +
            '<div style="color:#605e5c;font-size:13px;padding:20px 0;">Loading subscriptions…</div>' +
            '</div>';

        var body = function () { return document.getElementById('aimPickerBody'); };

        _makeArmClient().listSubscriptions()
            .then(function (subs) {
                if (!body()) return;
                if (!subs.length) {
                    body().innerHTML = '<div style="color:#a4262c;font-size:13px;">No subscriptions found.</div>';
                    return;
                }
                body().innerHTML =
                    '<div style="margin-bottom:16px;">' +
                    '<label style="display:block;font-size:12px;font-weight:600;margin-bottom:4px;">Subscription</label>' +
                    '<select id="aimSubPicker" style="' + _inputStyle() + 'width:100%;" onchange="_llmAimLoadClusters()">' +
                    '<option value="">— select a subscription —</option>' +
                    _armSubOptions(subs, _draft.aksAiManager && _draft.aksAiManager.subscriptionId) +
                    '</select></div>' +
                    '<div id="aimClusterList"><div style="color:#a19f9d;font-size:12px;">Select a subscription to load clusters.</div></div>';
            })
            .catch(function (e) {
                if (!body()) return;
                body().innerHTML = '<div style="color:#a4262c;font-size:13px;">Failed to load subscriptions: ' + escapeHtml(e.message) + '</div>';
            });
    });
};

window._llmAimLoadClusters = async function () {
    var sel = document.getElementById('aimSubPicker');
    var subId = sel && sel.value;
    if (!subId) return;
    var listEl = document.getElementById('aimClusterList');
    if (listEl) listEl.innerHTML = '<div style="color:#605e5c;font-size:13px;">Loading AKS clusters…</div>';

    try {
        var arm = _makeArmClient();
        var [clusters, aiManagers] = await Promise.allSettled([
            arm.fetchAllPages(
                'https://management.azure.com/subscriptions/' + encodeURIComponent(subId) +
                '/providers/Microsoft.ContainerService/managedClusters?api-version=2024-06-01'
            ),
            arm.fetchAllPages(
                'https://management.azure.com/subscriptions/' + encodeURIComponent(subId) +
                '/providers/Microsoft.ContainerService/aiManagers?api-version=2026-05-02-preview'
            ),
        ]);

        if (!listEl) return;

        var clusterList = clusters.status === 'fulfilled' ? clusters.value : [];
        var aimList = aiManagers.status === 'fulfilled' ? aiManagers.value : [];

        if (!clusterList.length && !aimList.length) {
            listEl.innerHTML = '<div style="color:#605e5c;font-size:12px;">No AKS clusters or AI Managers found in this subscription.</div>';
            return;
        }

        var sections = '';

        // AI Managers (preview — may be empty)
        if (aimList.length) {
            var aimRows = aimList.map(function (r) {
                var rg = (r.id || '').split('/')[4] || '';
                var name = r.name || '';
                return '<tr style="cursor:pointer;" onclick="_llmAimSelectResource(' +
                    JSON.stringify(JSON.stringify({ subId: subId, rg: rg, name: name, type: 'aimanager' })) + ')">' +
                    '<td style="padding:8px 12px;border-bottom:1px solid #f3f2f1;">' + escapeHtml(name) + '</td>' +
                    '<td style="padding:8px 12px;border-bottom:1px solid #f3f2f1;color:#605e5c;">' + escapeHtml(rg) + '</td>' +
                    '<td style="padding:8px 12px;border-bottom:1px solid #f3f2f1;color:#605e5c;">' + escapeHtml(r.location || '') + '</td>' +
                    '</tr>';
            }).join('');
            sections +=
                '<div style="font-size:12px;font-weight:600;margin:12px 0 6px;">AI Managers</div>' +
                '<table style="width:100%;border-collapse:collapse;font-size:13px;">' +
                '<thead><tr style="background:#f3f2f1;">' +
                '<th style="text-align:left;padding:6px 12px;font-size:11px;color:#605e5c;">Name</th>' +
                '<th style="text-align:left;padding:6px 12px;font-size:11px;color:#605e5c;">Resource Group</th>' +
                '<th style="text-align:left;padding:6px 12px;font-size:11px;color:#605e5c;">Location</th>' +
                '</tr></thead><tbody>' + aimRows + '</tbody></table>';
        }

        // AKS clusters (as resource context)
        if (clusterList.length) {
            var clusterRows = clusterList.map(function (r) {
                var rg = (r.id || '').split('/')[4] || '';
                var fqdn = (r.properties && r.properties.fqdn) || '';
                return '<tr style="cursor:pointer;" onclick="_llmAimSelectResource(' +
                    JSON.stringify(JSON.stringify({ subId: subId, rg: rg, name: r.name, type: 'cluster', fqdn: fqdn })) + ')">' +
                    '<td style="padding:8px 12px;border-bottom:1px solid #f3f2f1;">' + escapeHtml(r.name || '') + '</td>' +
                    '<td style="padding:8px 12px;border-bottom:1px solid #f3f2f1;color:#605e5c;">' + escapeHtml(rg) + '</td>' +
                    '<td style="padding:8px 12px;border-bottom:1px solid #f3f2f1;color:#605e5c;">' + escapeHtml(r.location || '') + '</td>' +
                    '</tr>';
            }).join('');
            sections +=
                '<div style="font-size:12px;font-weight:600;margin:16px 0 6px;">AKS Clusters' +
                (aimList.length === 0 ? ' <span style="font-size:11px;font-weight:400;color:#605e5c;">(AI Manager API unavailable — select cluster to prefill subscription/RG)</span>' : '') +
                '</div>' +
                '<table style="width:100%;border-collapse:collapse;font-size:13px;">' +
                '<thead><tr style="background:#f3f2f1;">' +
                '<th style="text-align:left;padding:6px 12px;font-size:11px;color:#605e5c;">Name</th>' +
                '<th style="text-align:left;padding:6px 12px;font-size:11px;color:#605e5c;">Resource Group</th>' +
                '<th style="text-align:left;padding:6px 12px;font-size:11px;color:#605e5c;">Location</th>' +
                '</tr></thead><tbody>' + clusterRows + '</tbody></table>';
        }

        listEl.innerHTML = sections +
            '<div style="margin-top:8px;font-size:11px;color:#a19f9d;">Click a row to select.</div>';
    } catch (e) {
        if (listEl) listEl.innerHTML = '<div style="color:#a4262c;font-size:12px;">Failed to load: ' + escapeHtml(e.message) + '</div>';
    }
};

window._llmAimSelectResource = function (jsonStr) {
    try {
        var r = JSON.parse(jsonStr);
        _draft.aksAiManager.subscriptionId = r.subId || '';
        _draft.aksAiManager.resourceGroup  = r.rg || '';
        if (r.type === 'aimanager') {
            _draft.aksAiManager.aiManagerName = r.name || '';
        } else if (r.type === 'cluster') {
            // For cluster selection, clear aiManagerName and let user fill in
            _draft.aksAiManager.aiManagerName = '';
            _draft.aksAiManager.namespaceName  = '';
            var fqdn = r.fqdn || '';
            if (fqdn && !_draft.aksAiManager.endpoint) {
                _draft.aksAiManager.endpoint = 'https://' + fqdn + '/v1';
            }
        }
        _setDirty(true);
        closePanel();
        _renderForm();
        showToast('Resource selected: ' + r.name, 'success');
    } catch (e) {
        showToast('Failed to apply selection', 'error');
    }
};

// ── Test connection (Foundry) ─────────────────────────────────────────────────
window._llmTestFoundry = function () {
    if (_testing) return;
    var f = _draft.foundry || {};
    if (!f.baseUrl || !f.model) {
        showToast('Enter base URL and model name before testing', 'warning');
        return;
    }
    _testing = true;
    var btn = document.getElementById('llmTestBtn');
    var res = document.getElementById('llmTestResult');
    if (btn) btn.disabled = true;
    if (res) res.innerHTML = '<span style="color:#605e5c;">Testing…</span>';

    // POST the current draft to shim (saves temporarily), then the shim proxy-tests it
    // For now we call a quick HEAD/GET on the base URL to check reachability from the browser
    var probe = f.baseUrl.replace(/\/+$/, '') + '/models';
    var headers = {};
    if (f.apiKey) headers['api-key'] = f.apiKey;

    fetch(probe, { method: 'GET', headers: headers, signal: AbortSignal.timeout(8000) })
        .then(function (r) {
            _testing = false;
            if (btn) btn.disabled = false;
            if (r.ok || r.status === 401 || r.status === 403) {
                // 401/403 means the endpoint exists (just auth issue in browser, CORS)
                if (res) res.innerHTML =
                    '<span style="color:#1a7c1a;">✓ Endpoint reachable' +
                    (r.status === 401 || r.status === 403 ? ' (auth enforced — use shim to verify key)' : '') +
                    '</span>';
            } else {
                if (res) res.innerHTML = '<span style="color:#a4262c;">✗ HTTP ' + r.status + '</span>';
            }
        })
        .catch(function (e) {
            _testing = false;
            if (btn) btn.disabled = false;
            // CORS errors expected — endpoint might still be valid
            if (res) res.innerHTML =
                '<span style="color:#797775;">⚠ Cannot verify from browser (CORS). ' +
                'The shim will verify on first session use.</span>';
        });
};

// ── Save / Discard ────────────────────────────────────────────────────────────
window._llmSave = function () {
    if (!_draft) return;
    var body = {
        source: _draft.source,
        foundry: {
            type:            _draft.foundry.type,
            baseUrl:         _draft.foundry.baseUrl,
            model:           _draft.foundry.model,
            wireApi:         _draft.foundry.wireApi,
            azureApiVersion: _draft.foundry.azureApiVersion,
        },
        aksAiManager: {
            subscriptionId: _draft.aksAiManager.subscriptionId,
            resourceGroup:  _draft.aksAiManager.resourceGroup,
            aiManagerName:  _draft.aksAiManager.aiManagerName,
            namespaceName:  _draft.aksAiManager.namespaceName,
            endpoint:       _draft.aksAiManager.endpoint,
            model:          _draft.aksAiManager.model,
        },
    };
    // Include secrets only if user actually typed them
    if (_draft.foundry.apiKey)        body.foundry.apiKey        = _draft.foundry.apiKey;
    if (_draft.foundry.bearerToken)   body.foundry.bearerToken   = _draft.foundry.bearerToken;
    if (_draft.aksAiManager.apiKey)   body.aksAiManager.apiKey   = _draft.aksAiManager.apiKey;

    fetch('/api/llm-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    })
    .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then(function (data) {
        _saved = data;
        _draft = _deepClone(data);
        _setDirty(false);
        showToast(_providerLabel(data.source) + ' saved as active LLM source', 'success');
        _renderForm();
    })
    .catch(function (e) { showToast('Save failed: ' + e.message, 'error'); });
};

window._llmDiscard = function () {
    if (!_saved) return;
    _draft = _deepClone(_saved);
    _setDirty(false);
    _renderForm();
};

// ── Wire up ──────────────────────────────────────────────────────────────────
window.renderLlmConfig = renderLlmConfig;
registerBlade('llm-config', renderLlmConfig);
})();
