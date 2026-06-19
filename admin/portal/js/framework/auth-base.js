// ========================================
// Azure AD Authentication Base — Framework
// Reusable MSAL authentication shell.
// Domain prototypes extend via createAzureAuth().
// ========================================
(function() {
    'use strict';

    /**
     * Create a reusable Azure AD auth module.
     * @param {object} config
     * @param {string}   config.clientId    - Azure AD app registration client ID
     * @param {string}   config.authority   - e.g. 'https://login.microsoftonline.com/organizations'
     * @param {string}   config.redirectUri - Redirect URI for MSAL
     * @param {string[]} config.scopes      - Token scopes (e.g. ['https://management.azure.com/user_impersonation'])
     * @param {string}   [config.productName='Azure']    - Product name for splash screen
     * @param {string}   [config.storageKeyPrefix='app'] - localStorage key prefix
     * @param {string}   [config.splashTitle='Microsoft Azure'] - Splash screen title
     * @param {string}   [config.splashSubtitle='']      - Subtitle under title
     * @param {string}   [config.splashDescription='']   - Description below buttons
     * @param {string}   [config.splashIconPath='']      - Path for splash icon
     * @param {function} [config.onLoginSuccess]         - Callback after successful login(account, accessToken)
     * @param {function} [config.onLogout]               - Callback after logout
     * @param {function} [config.onSessionRestore]       - Callback after session restore (account)
     * @param {function} [config.renderSplashButtons]    - Custom function returning HTML for splash login buttons
     * @param {object}   [config.rpService]              - { url: '...' } for workload identity endpoint
     * @returns {object} Auth module
     */
    window.createAzureAuth = function(config) {
        config = config || {};

        var _msalInstance = null;
        var _accessToken = null;
        var _k8sToken = null;
        var _storageKeyAuth = (config.storageKeyPrefix || 'app') + '-authenticated';
        var _storageKeyHash = (config.storageKeyPrefix || 'app') + '-last-hash';

        // Auth state object
        var authState = {
            isAuthenticated: false,
            account: null,
            get accessToken() { return _accessToken; },
            set accessToken(val) { _accessToken = val; },
            get _k8sToken() { return _k8sToken; },
            set _k8sToken(val) { _k8sToken = val; },
            getToken: function() { return _accessToken; },
            getK8sToken: function() { return _k8sToken; }
        };

        // ---- Initialize MSAL ----
        function initMsal() {
            if (typeof msal === 'undefined') {
                console.warn('[auth-base] MSAL library not loaded — running in demo mode');
                return false;
            }

            var msalConfig = {
                auth: {
                    clientId: config.clientId,
                    authority: config.authority,
                    redirectUri: config.redirectUri
                },
                cache: {
                    cacheLocation: 'localStorage',
                    storeAuthStateInCookie: false
                },
                system: {
                    loggerOptions: {
                        logLevel: msal.LogLevel.Warning
                    }
                }
            };

            _msalInstance = new msal.PublicClientApplication(msalConfig);
            console.log('[auth-base] MSAL initialized');
            return true;
        }

        // ---- Check for existing MSAL accounts ----
        function getExistingAccounts() {
            if (!_msalInstance) return [];
            return _msalInstance.getAllAccounts();
        }

        // ---- Popup-based login ----
        async function loginPopup() {
            if (!_msalInstance) {
                console.error('[auth-base] MSAL not initialized');
                if (typeof showToast === 'function') showToast('MSAL not initialized. Check console for errors.', 'error');
                return null;
            }

            var loginRequest = {
                scopes: config.scopes,
                prompt: 'select_account'
            };

            try {
                var response = await _msalInstance.loginPopup(loginRequest);
                console.log('[auth-base] Login succeeded for', response.account.username);
                authState.account = response.account;
                authState.accessToken = response.accessToken;
                authState.isAuthenticated = true;
                localStorage.setItem(_storageKeyAuth, 'true');
                return { account: response.account, accessToken: response.accessToken };
            } catch (err) {
                if (err instanceof msal.BrowserAuthError && err.errorCode === 'user_cancelled') {
                    console.log('[auth-base] Login cancelled by user');
                    if (typeof showToast === 'function') showToast('Sign-in cancelled', 'info');
                } else {
                    if (typeof showToast === 'function') showToast('Sign-in failed: ' + err.message, 'error');
                    console.error('[auth-base] Login error:', err);
                }
                return null;
            }
        }

        // ---- Workload Identity login ----
        var WORKLOAD_IDENTITY_TIMEOUT_MS = 10000;

        async function loginWorkloadIdentity() {
            var rpBase = (config.rpService && config.rpService.url) || 'http://localhost:3001';
            var url = rpBase + '/auth/workload-identity';
            console.log('[auth-base] Workload Identity login started — POST', url);

            var controller = new AbortController();
            var timeoutId = setTimeout(function() {
                console.warn('[auth-base] Workload Identity fetch timed out after ' + WORKLOAD_IDENTITY_TIMEOUT_MS + 'ms');
                controller.abort();
            }, WORKLOAD_IDENTITY_TIMEOUT_MS);

            try {
                if (typeof showToast === 'function') showToast('Acquiring token via Workload Identity...', 'info');
                var resp = await fetch(url, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ resource: 'https://management.azure.com' }),
                    signal: controller.signal
                });
                clearTimeout(timeoutId);

                if (!resp.ok) {
                    var errBody = await resp.json().catch(function() { return {}; });
                    var errMsg = (errBody.error && typeof errBody.error === 'object')
                        ? errBody.error.message
                        : (errBody.error || errBody.message || 'HTTP ' + resp.status);
                    throw new Error(errMsg);
                }
                var data = await resp.json();
                console.log('[auth-base] Workload Identity token acquired, source:', data.source || 'unknown');

                authState.accessToken = data.access_token;
                authState.isAuthenticated = true;
                localStorage.setItem(_storageKeyAuth, 'true');
                var authSource = data.source || 'workload-identity';
                authState.account = {
                    name: authSource === 'azure-cli' ? 'Azure CLI' : 'Workload Identity',
                    username: data.client_id || authSource,
                    tenantId: data.tenant_id || '',
                    _isWorkloadIdentity: true
                };
                return { account: authState.account, accessToken: data.access_token, source: authSource };
            } catch (err) {
                clearTimeout(timeoutId);
                var msg = err.message || String(err);
                console.error('[auth-base] Workload Identity error:', err);

                if (err.name === 'AbortError') {
                    if (typeof showToast === 'function') showToast('Workload Identity login timed out — RP service at ' + rpBase + ' did not respond.', 'error');
                } else if (msg.indexOf('Failed to fetch') >= 0 || msg.indexOf('NetworkError') >= 0 || msg.indexOf('fetch') >= 0) {
                    if (typeof showToast === 'function') showToast('RP service not reachable at ' + rpBase + '.', 'error');
                } else {
                    if (typeof showToast === 'function') showToast('Workload Identity login failed: ' + msg, 'error');
                }
                return null;
            }
        }

        // ---- Silent token acquisition ----
        async function acquireTokenSilent(scopes) {
            var targetScopes = scopes || config.scopes;

            // Workload Identity path — no MSAL involved
            if (authState.account && authState.account._isWorkloadIdentity) {
                if (!authState.accessToken) {
                    throw new Error('Workload Identity token expired — re-login required');
                }
                return authState.accessToken;
            }

            if (!_msalInstance || !authState.account) {
                throw new Error('Not authenticated');
            }

            var authority = 'https://login.microsoftonline.com/' + (authState.account.tenantId || 'organizations');
            var tokenRequest = {
                scopes: targetScopes,
                account: authState.account,
                authority: authority
            };

            try {
                var response = await _msalInstance.acquireTokenSilent(tokenRequest);
                authState.accessToken = response.accessToken;
                return response.accessToken;
            } catch (err) {
                console.warn('[auth-base] Silent token failed —', err.errorCode, err.message);
                if (err instanceof msal.InteractionRequiredAuthError) {
                    try {
                        var response2 = await _msalInstance.acquireTokenPopup(tokenRequest);
                        authState.accessToken = response2.accessToken;
                        return response2.accessToken;
                    } catch (err2) {
                        console.error('[auth-base] Interactive also failed —', err2.message);
                        authState.isAuthenticated = false;
                        localStorage.removeItem(_storageKeyAuth);
                        authState.account = null;
                        authState.accessToken = null;
                        throw err2;
                    }
                }
                throw err;
            }
        }

        // ---- Acquire token for a different scope silently (no fallback popup) ----
        async function acquireTokenSilentOnly(scopes) {
            if (!authState.isAuthenticated || !_msalInstance || !authState.account) {
                return null;
            }
            var authority = 'https://login.microsoftonline.com/' + (authState.account.tenantId || 'organizations');
            var tokenRequest = {
                scopes: scopes,
                account: authState.account,
                authority: authority
            };
            try {
                var response = await _msalInstance.acquireTokenSilent(tokenRequest);
                return response.accessToken;
            } catch (err) {
                console.warn('[auth-base] acquireTokenSilentOnly failed —', err.message);
                return null;
            }
        }

        // ---- Logout ----
        function logout() {
            var wasWorkloadIdentity = authState.account && authState.account._isWorkloadIdentity;

            authState.isAuthenticated = false;
            localStorage.removeItem(_storageKeyAuth);
            authState.account = null;
            authState.accessToken = null;
            _k8sToken = null;

            // Only call MSAL logout if we used MSAL to sign in
            if (!wasWorkloadIdentity && _msalInstance) {
                _msalInstance.logoutPopup({
                    postLogoutRedirectUri: config.redirectUri
                }).catch(function() {
                    // Ignore popup close — session is already cleared locally
                });
            }

            if (typeof showToast === 'function') showToast('Signed out', 'info');
        }

        // ---- Auth UI helpers ----
        function getInitials(name) {
            if (!name) return 'U';
            var parts = name.trim().split(/\s+/);
            if (parts.length >= 2) return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
            return parts[0][0].toUpperCase();
        }

        function updateAvatarUI() {
            var avatarEl = document.getElementById('userAvatar');
            var avatarText = document.getElementById('avatarText');
            var avatarIcon = document.getElementById('avatarIcon');
            if (!avatarEl) return;

            if (authState.isAuthenticated && authState.account) {
                var initials = getInitials(authState.account.name || authState.account.username || 'U');
                if (avatarText) {
                    avatarText.textContent = initials;
                    avatarText.style.display = '';
                }
                if (avatarIcon) avatarIcon.style.display = 'none';
                avatarEl.title = authState.account.name || authState.account.username;
                avatarEl.style.background = '#0078D4';
                avatarEl.style.color = '#fff';
                avatarEl.style.borderRadius = '50%';
                avatarEl.style.width = '32px';
                avatarEl.style.height = '32px';
                avatarEl.style.justifyContent = 'center';
                avatarEl.style.padding = '0';
                avatarEl.style.fontSize = '13px';
            } else {
                if (avatarText) avatarText.style.display = 'none';
                if (avatarIcon) avatarIcon.style.display = '';
                avatarEl.title = 'Sign in';
                avatarEl.style.background = 'transparent';
                avatarEl.style.color = '#fff';
                avatarEl.style.borderRadius = '50%';
                avatarEl.style.width = '32px';
                avatarEl.style.height = '32px';
                avatarEl.style.padding = '0';
                avatarEl.style.fontSize = '13px';
            }
        }

        // ---- Login splash rendering ----
        function renderLoginSplash() {
            var content = document.getElementById('portalContent');
            var sidebar = document.getElementById('portalSidebar');
            if (!content) return;
            if (sidebar) sidebar.style.display = 'none';

            var iconHtml = '';
            if (config.splashIconPath && typeof azIcon === 'function') {
                iconHtml = '<div style="margin-bottom:24px;">' + azIcon(config.splashIconPath, 'icon-xxl', config.productName || 'Azure') + '</div>';
            }
            var title = config.splashTitle || 'Microsoft Azure';
            var subtitle = config.splashSubtitle || '';
            var description = config.splashDescription || 'Sign in to get started, or continue with demo data.';

            var buttonsHtml;
            if (typeof config.renderSplashButtons === 'function') {
                buttonsHtml = config.renderSplashButtons();
            } else {
                buttonsHtml =
                    '<button class="btn btn-primary auth-splash-btn" onclick="loginWithAzure()">Sign in with Azure</button>' +
                    '<button class="btn auth-splash-btn" onclick="skipLogin()">Continue with demo data</button>';
            }

            content.innerHTML =
                '<div class="auth-splash-container">' +
                    '<div class="auth-splash-card">' +
                        iconHtml +
                        '<h1 class="auth-splash-title">' + escapeHtml(title) + '</h1>' +
                        (subtitle ? '<div class="auth-splash-subtitle">' + escapeHtml(subtitle) + '</div>' : '') +
                        '<div class="auth-splash-buttons">' +
                            buttonsHtml +
                        '</div>' +
                        '<p class="auth-splash-description">' + escapeHtml(description) + '</p>' +
                    '</div>' +
                '</div>';
        }

        // ---- Persistence helpers ----
        function isAuthFlagSet() {
            return localStorage.getItem(_storageKeyAuth) === 'true';
        }

        function clearAuthFlag() {
            localStorage.removeItem(_storageKeyAuth);
        }

        function getStorageKeyHash() {
            return _storageKeyHash;
        }

        function getStorageKeyAuth() {
            return _storageKeyAuth;
        }

        // ---- Should-show-splash logic ----
        function shouldShowSplash() {
            if (authState.isAuthenticated) return false;
            if (isAuthFlagSet()) return false;
            if (sessionStorage.getItem('login_skipped')) return false;
            if (window.location.hash && window.location.hash !== '#/' && window.location.hash !== '#') return false;
            return true;
        }

        // ---- Return public API ----
        return {
            state: authState,
            initMsal: initMsal,
            getExistingAccounts: getExistingAccounts,
            loginPopup: loginPopup,
            loginWorkloadIdentity: loginWorkloadIdentity,
            acquireTokenSilent: acquireTokenSilent,
            acquireTokenSilentOnly: acquireTokenSilentOnly,
            logout: logout,
            getInitials: getInitials,
            updateAvatarUI: updateAvatarUI,
            renderLoginSplash: renderLoginSplash,
            shouldShowSplash: shouldShowSplash,
            isAuthFlagSet: isAuthFlagSet,
            clearAuthFlag: clearAuthFlag,
            getStorageKeyHash: getStorageKeyHash,
            getStorageKeyAuth: getStorageKeyAuth
        };
    };
})();
