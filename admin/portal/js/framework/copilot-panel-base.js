// ========================================
// Copilot Panel Base — Framework
// Reusable chat panel UI for Azure Portal prototypes.
// Domain prototypes create an instance via createCopilotPanel().
// Depends on: utils.js (escapeHtml), icons.js (ICONS),
//             components.js (azIcon)
// ========================================
(function() {
    'use strict';

    // ---- Markdown → HTML Formatter (domain-agnostic) ----
    function _formatMarkdown(text) {
        if (!text) return '';
        var html = escapeHtml(text);

        // Protect code blocks from further processing
        var codeBlocks = [];
        html = html.replace(/```(\w*)\n([\s\S]*?)```/g, function(_, lang, code) {
            var langClass = lang ? ' class="language-' + lang + '"' : ' class="language-yaml"';
            var blocks = code.split(/\n(?=# \d+[\.\):]?\s)/);
            var rendered;
            if (blocks.length > 1) {
                rendered = blocks.map(function(block) {
                    block = block.replace(/^\n+|\n+$/g, '');
                    if (!block) return '';
                    return '<pre style="margin:4px 0;"><code' + langClass + '>' + block + '</code></pre>';
                }).join('');
            } else {
                rendered = '<pre><code' + langClass + '>' + code + '</code></pre>';
            }
            var placeholder = '\x00CODEBLOCK' + codeBlocks.length + '\x00';
            codeBlocks.push(rendered);
            return placeholder;
        });

        // Inline code
        html = html.replace(/`([^`]+)`/g, '<code>$1</code>');
        // Bold
        html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
        // Italic
        html = html.replace(/\*([^*]+)\*/g, '<em>$1</em>');
        // Links
        html = html.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank" style="color:#0078d4;">$1</a>');

        // Tables — pipe-delimited rows with a separator line
        html = html.replace(/((?:\|[^\n]+\|\n?)+)/g, function(block) {
            var rows = block.trim().split('\n').filter(function(r) { return r.trim().length > 0; });
            if (rows.length < 2) return block;
            var isSep = /^\|[\s:]*-+[\s:]*(\|[\s:]*-+[\s:]*)+\|?$/.test(rows[1].trim());
            if (!isSep) return block;

            var tableHtml = '<table style="border-collapse:collapse;width:100%;margin:8px 0;font-size:13px;">';
            var hCells = rows[0].split('|').filter(function(c) { return c.trim() !== ''; });
            tableHtml += '<tr>';
            for (var h = 0; h < hCells.length; h++) {
                tableHtml += '<th style="border:1px solid #edebe9;padding:6px 10px;background:#f3f2f1;text-align:left;font-weight:600;">' + hCells[h].trim() + '</th>';
            }
            tableHtml += '</tr>';
            for (var r = 2; r < rows.length; r++) {
                var cells = rows[r].split('|').filter(function(c) { return c.trim() !== ''; });
                tableHtml += '<tr>';
                for (var c = 0; c < cells.length; c++) {
                    tableHtml += '<td style="border:1px solid #edebe9;padding:6px 10px;">' + cells[c].trim() + '</td>';
                }
                tableHtml += '</tr>';
            }
            tableHtml += '</table>';
            return tableHtml;
        });

        // Headings
        html = html.replace(/^#### (.+)$/gm, '<h5 style="margin:12px 0 4px;font-size:13px;">$1</h5>');
        html = html.replace(/^### (.+)$/gm, '<h4 style="margin:14px 0 6px;font-size:14px;">$1</h4>');
        html = html.replace(/^## (.+)$/gm, '<h3 style="margin:16px 0 6px;font-size:15px;">$1</h3>');
        html = html.replace(/^# (.+)$/gm, '<h3 style="margin:16px 0 8px;font-size:16px;">$1</h3>');

        // Lists (unordered) — support indented sub-items
        html = html.replace(/^  - (.+)$/gm, '<li class="cp-sub">$1</li>');
        html = html.replace(/^- (.+)$/gm, '<li>$1</li>');
        html = html.replace(/(<li[^>]*>.*<\/li>\n?)+/g, '<ul style="margin:4px 0 4px 8px;padding-left:16px;">$&</ul>');
        // Lists (ordered)
        html = html.replace(/^\d+\. (.+)$/gm, '<li>$1</li>');
        // Paragraphs
        html = html.replace(/\n\n/g, '</p><p>');
        html = '<p>' + html + '</p>';
        html = html.replace(/<p><\/p>/g, '');
        // Line breaks within paragraphs
        html = html.replace(/\n/g, '<br>');
        // Re-insert protected code blocks
        for (var ci = 0; ci < codeBlocks.length; ci++) {
            html = html.replace('\x00CODEBLOCK' + ci + '\x00', codeBlocks[ci]);
        }
        return html;
    }

    // ---- Copilot Icon Helper ----
    function _copilotIcon(sizeClass) {
        return '<span class="cp-icon ' + (sizeClass || '') + '"></span>';
    }

    // ---- Scroll / Visibility Helpers ----
    function _isElementInView(el, container) {
        var elRect = el.getBoundingClientRect();
        var containerRect = container.getBoundingClientRect();
        return elRect.top >= containerRect.top && elRect.top < containerRect.bottom;
    }

    function _showNewMessageOverlay() {
        var overlay = document.getElementById('cpNewMessageOverlay');
        if (overlay) overlay.classList.add('cp-visible');
    }

    function _hideNewMessageOverlay() {
        var overlay = document.getElementById('cpNewMessageOverlay');
        if (overlay) overlay.classList.remove('cp-visible');
    }

    /**
     * Create a reusable Copilot chat panel.
     *
     * @param {object}   config
     * @param {string}   [config.globalName='copilotPanel']  Window global name for onclick refs
     * @param {string}   [config.panelId='copilotPanel']     DOM element ID for the panel container
     * @param {function} config.onSendMessage                async (message, context) => string
     * @param {function} [config.getContext]                  () => object
     * @param {function} [config.isDemoMode]                  () => boolean
     * @param {function} [config.getUserName]                 () => string
     * @param {function} [config.getUserInitials]             () => string
     * @param {function} [config.getSuggestedPrompts]         (ctx) => string[]
     * @param {function} [config.renderResourceContext]       (ctx) => string (HTML)
     * @param {string}   [config.welcomeSubtitle]             Welcome screen subtitle (HTML allowed)
     * @param {string}   [config.placeholder]                 Input placeholder text
     * @param {string}   [config.disclaimer]                  Footer disclaimer text
     * @param {string}   [config.errorSuffix]                 Appended after error messages
     * @returns {object} Panel instance
     */
    window.createCopilotPanel = function(config) {
        config = config || {};

        var _globalName = config.globalName || 'copilotPanel';
        var _panelId = config.panelId || 'copilotPanel';

        // ---- State ----
        var _isOpen = false;
        var _messages = [];
        var _isTyping = false;
        var _pendingNewMessageIndex = -1;

        // ---- Callbacks (all have safe defaults) ----
        var _onSendMessage = config.onSendMessage || function() { return Promise.resolve('No message handler configured.'); };
        var _getContext = config.getContext || function() { return {}; };
        var _isDemoMode = config.isDemoMode || function() { return true; };
        var _getUserName = config.getUserName || function() { return 'there'; };
        var _getUserInitials = config.getUserInitials || function() { return 'U'; };
        var _getSuggestedPrompts = config.getSuggestedPrompts || function() { return []; };
        var _renderResourceContext = config.renderResourceContext || function() { return ''; };
        var _welcomeSubtitle = config.welcomeSubtitle || 'How can I help you today?';
        var _placeholder = config.placeholder || 'I want to ...';
        var _disclaimer = config.disclaimer || 'Copilot-generated content may be incorrect';
        var _errorSuffix = config.errorSuffix || 'Please try again.';

        var _self; // forward reference for internal method calls

        // ---- Scroll handler ----
        function _onMessagesScroll() {
            var messagesEl = document.getElementById('cpMessages');
            if (!messagesEl) return;
            var lastMsg = messagesEl.querySelector('.cp-msg:last-of-type');
            if (lastMsg && _isElementInView(lastMsg, messagesEl)) {
                _hideNewMessageOverlay();
            }
        }

        // ---- Full Panel Render ----
        function _render() {
            var panel = document.getElementById(_panelId);
            if (!panel) return;

            var ctx = _getContext();
            var isDemo = _isDemoMode();
            var html = '';

            // Header
            html += '<div class="cp-header">' +
                '<h2 class="cp-header-title">' + _copilotIcon() + ' Copilot</h2>' +
                '<div class="cp-header-actions">' +
                    '<button class="cp-header-btn" onclick="' + _globalName + '.newChat()" title="New chat">' +
                        azIcon(ICONS.add, 'icon-sm') +
                    '</button>' +
                    '<button class="cp-header-btn" onclick="' + _globalName + '.close()" title="Close">' +
                        azIcon(ICONS.close, 'icon-sm') +
                    '</button>' +
                '</div>' +
            '</div>';

            // Demo mode notice
            if (isDemo) {
                html += '<div class="cp-demo-notice">' +
                    azIcon(ICONS.info, 'icon-sm') +
                    ' Demo mode \u2014 responses are simulated' +
                '</div>';
            }

            // Messages area
            html += '<div class="cp-messages" id="cpMessages">';

            if (_messages.length === 0) {
                // Welcome screen
                html += '<div class="cp-welcome">' +
                    '<div class="cp-welcome-icon">' + _copilotIcon('cp-icon-xl') + '</div>' +
                    '<div class="cp-welcome-greeting">Hello ' + escapeHtml(_getUserName()) + '!</div>' +
                    '<div class="cp-welcome-subtitle">' + _welcomeSubtitle + '</div>' +
                '</div>';

                // Resource context badge (domain-specific)
                var resourceHtml = _renderResourceContext(ctx);
                if (resourceHtml) html += resourceHtml;

                // Suggestion cards
                var prompts = _getSuggestedPrompts(ctx);
                if (prompts && prompts.length > 0) {
                    html += '<div class="cp-suggestions">';
                    for (var i = 0; i < prompts.length; i++) {
                        html += '<button class="cp-suggestion" data-suggestion="' + escapeHtml(prompts[i]) + '" onclick="' + _globalName + '.sendMessage(this.dataset.suggestion)">' +
                            _copilotIcon('cp-icon-sm') +
                            '<span>' + escapeHtml(prompts[i]) + '</span>' +
                        '</button>';
                    }
                    html += '</div>';
                }
            } else {
                // Chat messages
                for (var m = 0; m < _messages.length; m++) {
                    var msg = _messages[m];
                    if (msg.role === 'user') {
                        html += '<div class="cp-msg cp-msg-user" data-msg-index="' + m + '">' +
                            '<div class="cp-msg-avatar">' + escapeHtml(_getUserInitials()) + '</div>' +
                            '<div class="cp-msg-bubble">' + escapeHtml(msg.content) + '</div>' +
                        '</div>';
                    } else {
                        html += '<div class="cp-msg cp-msg-ai" data-msg-index="' + m + '">' +
                            '<div class="cp-msg-avatar">' + _copilotIcon('cp-icon-sm') + '</div>' +
                            '<div class="cp-msg-bubble">' + _formatMarkdown(msg.content) + '</div>' +
                        '</div>';
                    }
                }

                // Typing indicator
                if (_isTyping) {
                    html += '<div class="cp-typing">' +
                        '<div class="cp-msg-avatar" style="background:transparent;">' + _copilotIcon('cp-icon-sm') + '</div>' +
                        '<div class="cp-typing-dots">' +
                            '<div class="cp-typing-dot"></div>' +
                            '<div class="cp-typing-dot"></div>' +
                            '<div class="cp-typing-dot"></div>' +
                        '</div>' +
                    '</div>';
                }
            }

            html += '</div>';

            // New message overlay
            html += '<div class="cp-new-message-overlay" id="cpNewMessageOverlay" onclick="' + _globalName + '._scrollToNewMessage()">' +
                '<svg width="14" height="14" viewBox="0 0 16 16"><path d="M8 12l-4.5-4.5L4.9 6l2.6 2.6V2h1v6.6L11.1 6l1.4 1.5z"/></svg>' +
                'New message' +
            '</div>';

            // Input area
            html += '<div class="cp-input-area">' +
                '<div class="cp-input-row">' +
                    '<textarea class="cp-input-textarea" id="cpInput" rows="1" placeholder="' + escapeHtml(_placeholder) + '" onkeydown="' + _globalName + '._onInputKeydown(event)" oninput="' + _globalName + '._autoResize(this)"></textarea>' +
                    '<button class="cp-send-btn" id="cpSendBtn" onclick="' + _globalName + '._sendFromInput()" title="Send"' + (_isTyping ? ' disabled' : '') + '>' +
                        '<svg width="16" height="16" viewBox="0 0 16 16"><path d="M1.5 1.7l13 6.3-13 6.3V9.5L9 8 1.5 6.5V1.7z"/></svg>' +
                    '</button>' +
                '</div>' +
            '</div>';

            // Disclaimer
            html += '<div class="cp-disclaimer">' + escapeHtml(_disclaimer) + '</div>';

            panel.innerHTML = html;

            // Syntax highlighting (if Prism is loaded)
            if (window.Prism) {
                Prism.highlightAllUnder(panel);
            }

            // Scroll management & new-message overlay
            var messagesEl = document.getElementById('cpMessages');
            if (messagesEl) {
                if (_pendingNewMessageIndex >= 0) {
                    var newMsgEl = messagesEl.querySelector('[data-msg-index="' + _pendingNewMessageIndex + '"]');
                    if (newMsgEl && !_isElementInView(newMsgEl, messagesEl)) {
                        _showNewMessageOverlay();
                    } else {
                        _hideNewMessageOverlay();
                    }
                    _pendingNewMessageIndex = -1;
                } else {
                    messagesEl.scrollTop = messagesEl.scrollHeight;
                    _hideNewMessageOverlay();
                }
                messagesEl.addEventListener('scroll', _onMessagesScroll);
            }
        }

        // ---- Public API ----
        _self = {
            open: function() {
                if (_isOpen) return;
                _isOpen = true;
                var panel = document.getElementById(_panelId);
                if (panel) {
                    _render();
                    requestAnimationFrame(function() {
                        panel.classList.add('cp-panel-open');
                    });
                }
                setTimeout(function() {
                    var input = document.getElementById('cpInput');
                    if (input) input.focus();
                }, 300);
            },

            close: function() {
                if (!_isOpen) return;
                _isOpen = false;
                var panel = document.getElementById(_panelId);
                if (panel) {
                    panel.classList.remove('cp-panel-open');
                }
            },

            toggle: function() {
                if (_isOpen) {
                    _self.close();
                } else {
                    _self.open();
                }
            },

            isOpen: function() {
                return _isOpen;
            },

            newChat: function() {
                _messages = [];
                _isTyping = false;
                _render();
                var input = document.getElementById('cpInput');
                if (input) input.focus();
            },

            /** Clear message history without re-rendering (used before sendMessage). */
            clearMessages: function() {
                _messages = [];
                _isTyping = false;
            },

            sendMessage: function(text) {
                if (!text || !text.trim() || _isTyping) return;
                text = text.trim();

                if (!_isOpen) _self.open();

                _messages.push({ role: 'user', content: text });
                _isTyping = true;
                _render();

                var ctx = _getContext();
                _onSendMessage(text, ctx).then(function(response) {
                    _messages.push({ role: 'assistant', content: response });
                    _pendingNewMessageIndex = _messages.length - 1;
                    _isTyping = false;
                    _render();
                }).catch(function(err) {
                    _messages.push({ role: 'assistant', content: 'Sorry, I encountered an error: ' + err.message + '\n\n' + _errorSuffix });
                    _pendingNewMessageIndex = _messages.length - 1;
                    _isTyping = false;
                    _render();
                });
            },

            /** Re-render if panel is open and showing the welcome screen. */
            updateContext: function() {
                if (_isOpen && _messages.length === 0) {
                    _render();
                }
            },

            _sendFromInput: function() {
                var input = document.getElementById('cpInput');
                if (!input) return;
                var text = input.value;
                input.value = '';
                input.style.height = 'auto';
                _self.sendMessage(text);
            },

            _onInputKeydown: function(e) {
                if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    _self._sendFromInput();
                }
            },

            _autoResize: function(textarea) {
                textarea.style.height = 'auto';
                textarea.style.height = Math.min(textarea.scrollHeight, 120) + 'px';
                var btn = document.getElementById('cpSendBtn');
                if (btn) {
                    btn.disabled = !textarea.value.trim() || _isTyping;
                }
            },

            _scrollToNewMessage: function() {
                var messagesEl = document.getElementById('cpMessages');
                if (!messagesEl) return;
                var allMsgs = messagesEl.querySelectorAll('.cp-msg-ai');
                var lastAiMsg = allMsgs.length ? allMsgs[allMsgs.length - 1] : null;
                if (lastAiMsg) {
                    lastAiMsg.scrollIntoView({ behavior: 'smooth', block: 'start' });
                }
                _hideNewMessageOverlay();
            }
        };

        return _self;
    };
})();
