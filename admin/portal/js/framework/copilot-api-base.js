// ========================================
// Copilot API Client Base — Framework
// Reusable API client for Copilot chat endpoints.
// Domain prototypes extend via createCopilotApiClient().
// ========================================
(function() {
    'use strict';

    /**
     * Create a reusable Copilot API client.
     * @param {object} config
     * @param {string|function} config.baseUrl - RP base URL or function returning it
     * @param {string}   [config.chatEndpoint='/api/copilot/chat'] - Chat API path
     * @param {number}   [config.timeout=90000] - Request timeout in ms
     * @returns {object} API client with chat(), post(), clearHistory(), getSessionId(), getHistory()
     */
    window.createCopilotApiClient = function(config) {
        config = config || {};

        var _sessionId = 'session-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
        var _conversationHistory = [];
        var _timeout = config.timeout || 90000;
        var _chatEndpoint = config.chatEndpoint || '/api/copilot/chat';

        function _getBaseUrl() {
            if (typeof config.baseUrl === 'function') return config.baseUrl();
            return config.baseUrl || 'http://localhost:3001';
        }

        /**
         * Generic POST with timeout, rate-limit handling, and error formatting.
         */
        async function _post(endpoint, body) {
            var url = _getBaseUrl() + endpoint;
            var controller = new AbortController();
            var timeoutId = setTimeout(function() { controller.abort(); }, _timeout);

            try {
                var resp = await fetch(url, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(body),
                    signal: controller.signal,
                });
                clearTimeout(timeoutId);

                if (resp.status === 429) {
                    throw new Error('Rate limit exceeded. Please wait a moment before trying again.');
                }
                if (!resp.ok) {
                    var err = await resp.json().catch(function() { return {}; });
                    throw new Error(
                        (err.error && err.error.message) || 'Copilot request failed (HTTP ' + resp.status + ')'
                    );
                }
                return await resp.json();
            } catch (err) {
                clearTimeout(timeoutId);
                if (err.name === 'AbortError') {
                    throw new Error('Copilot request timed out. Please try again.');
                }
                throw err;
            }
        }

        return {
            /**
             * Send a chat message with conversation history.
             * @param {string} message
             * @param {object} [context]
             * @returns {Promise<{response: string, source: string, model: string, usage: object}>}
             */
            chat: async function(message, context) {
                var body = {
                    message: message,
                    context: context || {},
                    conversationHistory: _conversationHistory.slice(-10),
                    sessionId: _sessionId,
                };
                var data = await _post(_chatEndpoint, body);
                _conversationHistory.push({ role: 'user', content: message });
                _conversationHistory.push({ role: 'assistant', content: data.response });
                return data;
            },

            /**
             * POST to a custom endpoint. Automatically injects sessionId.
             * Use this from domain code to add product-specific API methods.
             * @param {string} endpoint - e.g. '/api/copilot/generate-fix'
             * @param {object} body
             * @returns {Promise<object>}
             */
            post: function(endpoint, body) {
                var fullBody = Object.assign({}, body || {}, { sessionId: _sessionId });
                return _post(endpoint, fullBody);
            },

            /** Clear conversation history (e.g. when switching context). */
            clearHistory: function() {
                _conversationHistory = [];
            },

            /** Get the current session ID. */
            getSessionId: function() {
                return _sessionId;
            },

            /** Get a copy of conversation history. */
            getHistory: function() {
                return _conversationHistory.slice();
            }
        };
    };
})();
