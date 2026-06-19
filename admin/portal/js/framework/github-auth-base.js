// ========================================
// GitHub Authentication Base — Framework
// Reusable GitHub OAuth device flow.
// Domain prototypes extend via createGitHubAuth().
// ========================================
(function() {
    'use strict';

    /**
     * Create a reusable GitHub device-flow auth module.
     * @param {object} config
     * @param {string}   [config.rpBaseUrl='http://localhost:3001'] - RP proxy base URL or function
     * @param {string}   [config.storageKey='app-github-auth']     - localStorage key
     * @param {string}   [config.scope='repo']                     - GitHub OAuth scope
     * @param {number}   [config.tokenExpiryMs=28800000]           - Token TTL (default 8h)
     * @param {function} [config.getClientId]                      - Function returning GitHub client ID
     * @param {function} [config.onAuthenticated]                  - Callback(user) after auth success
     * @param {function} [config.onLogout]                         - Callback after logout
     * @returns {object} GitHub auth module
     */
    window.createGitHubAuth = function(config) {
        config = config || {};

        var _storageKey = config.storageKey || 'app-github-auth';
        var _tokenExpiryMs = config.tokenExpiryMs || (8 * 60 * 60 * 1000);
        var _scope = config.scope || 'repo';

        function _getRpBase() {
            if (typeof config.rpBaseUrl === 'function') return config.rpBaseUrl();
            return config.rpBaseUrl || 'http://localhost:3001';
        }

        // Auth state
        var authState = {
            isAuthenticated: false,
            token: null,
            user: null,
            tokenAcquiredAt: null
        };

        // ---- Restore from localStorage ----
        (function _restore() {
            try {
                var raw = localStorage.getItem(_storageKey);
                if (!raw) return;
                var saved = JSON.parse(raw);
                if (!saved || !saved.token || !saved.tokenAcquiredAt) return;
                if ((Date.now() - saved.tokenAcquiredAt) > _tokenExpiryMs) {
                    console.log('[github-auth-base] Stored token expired — clearing');
                    localStorage.removeItem(_storageKey);
                    return;
                }
                authState.token = saved.token;
                authState.user = saved.user || null;
                authState.tokenAcquiredAt = saved.tokenAcquiredAt;
                authState.isAuthenticated = true;
                console.log('[github-auth-base] Restored session for', (saved.user && saved.user.login) || 'unknown');
            } catch(e) {
                console.warn('[github-auth-base] Failed to restore:', e);
            }
        })();

        function _persist() {
            try {
                if (authState.isAuthenticated && authState.token) {
                    localStorage.setItem(_storageKey, JSON.stringify({
                        token: authState.token,
                        user: authState.user,
                        tokenAcquiredAt: authState.tokenAcquiredAt
                    }));
                } else {
                    localStorage.removeItem(_storageKey);
                }
            } catch(e) { /* no-op */ }
        }

        function _isExpired() {
            if (!authState.tokenAcquiredAt) return false;
            return (Date.now() - authState.tokenAcquiredAt) > _tokenExpiryMs;
        }

        function _clearExpired() {
            console.log('[github-auth-base] Token expired — clearing');
            authState.isAuthenticated = false;
            authState.token = null;
            authState.user = null;
            authState.tokenAcquiredAt = null;
            _persist();
            if (typeof showToast === 'function') {
                showToast('GitHub session expired. Please sign in again.', 'warning');
            }
        }

        // ---- Device flow login ----
        function startDeviceFlow(clientId) {
            var rpBase = _getRpBase();
            fetch(rpBase + '/github/device-code', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ clientId: clientId, scope: _scope })
            })
            .then(function(resp) {
                if (!resp.ok) {
                    return resp.json().then(function(err) {
                        throw new Error(err.error ? (err.error.message || err.error) : 'HTTP ' + resp.status);
                    });
                }
                return resp.json();
            })
            .then(function(data) {
                if (data.error) {
                    throw new Error(data.error_description || data.error);
                }
                _showDeviceCodeDialog(data, clientId);
            })
            .catch(function(err) {
                var msg = err.message || String(err);
                if (msg.indexOf('fetch') >= 0 || msg.indexOf('NetworkError') >= 0 || msg.indexOf('Failed') >= 0) {
                    if (typeof showToast === 'function') showToast('GitHub login failed: RP service not reachable at ' + rpBase, 'error');
                } else {
                    if (typeof showToast === 'function') showToast('GitHub login failed: ' + msg, 'error');
                }
                console.error('[github-auth-base] Device flow error:', err);
            });
        }

        // ---- Device code dialog ----
        function _showDeviceCodeDialog(deviceData, clientId) {
            var userCode = deviceData.user_code || '';
            var verificationUri = deviceData.verification_uri || 'https://github.com/login/device';
            var deviceCode = deviceData.device_code || '';
            var interval = (deviceData.interval || 5) * 1000;

            var dialogHtml =
                '<div class="dialog" style="max-width:440px;">' +
                    '<div class="dialog-header"><h3>Connect to GitHub</h3></div>' +
                    '<div class="dialog-body" style="text-align:center;">' +
                        '<p style="font-size:13px;color:var(--color-text-secondary);margin-bottom:8px;">Step 1: Copy this code</p>' +
                        '<div style="margin-bottom:12px;">' +
                            '<span id="githubUserCode" style="font-family:Consolas,monospace;font-size:28px;font-weight:700;letter-spacing:4px;padding:8px 16px;background:#f3f2f1;border-radius:4px;display:inline-block;user-select:all;">' +
                                escapeHtml(userCode) +
                            '</span>' +
                        '</div>' +
                        '<button class="cmd-btn" id="copyCodeBtn" onclick="copyToClipboard(\'' + escapeHtml(userCode) + '\')">' +
                            cmdIcon('copy') + ' Copy code</button>' +
                        '<p style="font-size:13px;color:var(--color-text-secondary);margin-top:16px;margin-bottom:8px;">Step 2: Open GitHub and paste the code</p>' +
                        '<a href="' + verificationUri + '" target="_blank" class="btn btn-primary" style="display:inline-block;text-decoration:none;margin-bottom:12px;">Open github.com/login/device</a>' +
                        '<p id="deviceFlowStatus" style="font-size:12px;color:var(--color-text-secondary);margin-top:12px;">Waiting for authorization...</p>' +
                    '</div>' +
                    '<div class="dialog-footer">' +
                        '<button class="btn" onclick="_stopGitHubPolling();closeDialog()">Cancel</button>' +
                    '</div>' +
                '</div>';

            openDialog(dialogHtml);
            try { navigator.clipboard.writeText(userCode); } catch(e) { /* fallback */ }
            startPolling(clientId, deviceCode, interval);
        }

        // ---- Polling ----
        var _pollTimer = null;

        function startPolling(clientId, deviceCode, interval) {
            stopPolling();
            var rpBase = _getRpBase();
            var pollStartTime = Date.now();
            var POLL_TIMEOUT_MS = 15 * 60 * 1000;

            function _pollOnce() {
                if (Date.now() - pollStartTime > POLL_TIMEOUT_MS) {
                    stopPolling();
                    var statusEl = document.getElementById('deviceFlowStatus') || document.getElementById('wizardDeviceFlowStatus');
                    if (statusEl) statusEl.textContent = 'Device code expired. Please try again.';
                    if (typeof showToast === 'function') showToast('GitHub device code expired. Please try signing in again.', 'warning');
                    return;
                }

                fetch(rpBase + '/github/device-token', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ clientId: clientId, deviceCode: deviceCode })
                })
                .then(function(resp) { return resp.json(); })
                .then(function(data) {
                    if (data.access_token) {
                        stopPolling();
                        _setToken(data.access_token);
                        if (typeof closeDialog === 'function') closeDialog();
                    } else if (data.error === 'slow_down') {
                        stopPolling();
                        _pollTimer = setInterval(_pollOnce, interval + 5000);
                    } else if (data.error === 'expired_token') {
                        stopPolling();
                        var statusEl = document.getElementById('deviceFlowStatus') || document.getElementById('wizardDeviceFlowStatus');
                        if (statusEl) statusEl.textContent = 'Device code expired. Please try again.';
                        if (typeof showToast === 'function') showToast('GitHub device code expired. Please try signing in again.', 'warning');
                    } else if (data.error && data.error !== 'authorization_pending') {
                        stopPolling();
                        var statusEl2 = document.getElementById('deviceFlowStatus') || document.getElementById('wizardDeviceFlowStatus');
                        if (statusEl2) statusEl2.textContent = 'Authorization failed: ' + (data.error_description || data.error);
                    }
                })
                .catch(function() {
                    // Network error — keep trying (timeout guard above)
                });
            }

            _pollTimer = setInterval(_pollOnce, interval);
        }

        function stopPolling() {
            if (_pollTimer) {
                clearInterval(_pollTimer);
                _pollTimer = null;
            }
        }

        function _setToken(token) {
            authState.token = token;
            authState.tokenAcquiredAt = Date.now();

            fetch('https://api.github.com/user', {
                headers: { 'Authorization': 'token ' + token }
            })
            .then(function(resp) {
                if (!resp.ok) throw new Error('Invalid token');
                return resp.json();
            })
            .then(function(user) {
                authState.user = {
                    login: user.login,
                    name: user.name || user.login,
                    avatar: user.avatar_url
                };
                authState.isAuthenticated = true;
                _persist();
                if (typeof showToast === 'function') showToast('Connected to GitHub as ' + authState.user.login, 'success');
                if (typeof config.onAuthenticated === 'function') config.onAuthenticated(authState.user);
            })
            .catch(function(err) {
                authState.token = null;
                authState.isAuthenticated = false;
                authState.user = null;
                authState.tokenAcquiredAt = null;
                _persist();
                if (typeof showToast === 'function') showToast('GitHub authentication failed: ' + err.message, 'error');
            });
        }

        // ---- Status helpers ----
        function isAuthenticated() {
            if (authState.isAuthenticated && _isExpired()) {
                _clearExpired();
                return false;
            }
            return authState.isAuthenticated === true;
        }

        function getToken() {
            if (authState.token && _isExpired()) {
                _clearExpired();
                return null;
            }
            return authState.token;
        }

        // ---- Logout ----
        function logout() {
            authState.isAuthenticated = false;
            authState.token = null;
            authState.user = null;
            authState.tokenAcquiredAt = null;
            _persist();
            if (typeof showToast === 'function') showToast('Disconnected from GitHub', 'info');
            if (typeof config.onLogout === 'function') config.onLogout();
        }

        return {
            state: authState,
            startDeviceFlow: startDeviceFlow,
            startPolling: startPolling,
            stopPolling: stopPolling,
            isAuthenticated: isAuthenticated,
            getToken: getToken,
            logout: logout,
            getStorageKey: function() { return _storageKey; }
        };
    };
})();
