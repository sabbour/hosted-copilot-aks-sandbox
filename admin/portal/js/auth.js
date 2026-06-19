// ============================================================
// Sandbox Portal Auth — MSAL Entra ID authentication
// Loaded after MSAL CDN, before blade scripts.
// ============================================================
(function () {
    'use strict';

    var CLIENT_ID = '2cfbe99c-9192-4948-9389-03a9b3efe717';
    var TENANT_ID = '72f988bf-86f1-41af-91ab-2d7cd011db47';
    var TOKEN_KEY = 'sbx-admin-token';
    var TOKEN_EXP_KEY = 'sbx-admin-token-exp';

    var _msalInstance = null;

    function _msalConfig() {
        return {
            auth: {
                clientId: CLIENT_ID,
                authority: 'https://login.microsoftonline.com/' + TENANT_ID,
                redirectUri: window.location.origin + '/auth.html'
            },
            cache: { cacheLocation: 'localStorage', storeAuthStateInCookie: false }
        };
    }

    function _getMsal() {
        if (_msalInstance) return _msalInstance;
        if (typeof msal === 'undefined') return null;
        _msalInstance = new msal.PublicClientApplication(_msalConfig());
        return _msalInstance;
    }

    // Public: get the stored token (null if absent or expired)
    window.sandboxGetToken = function () {
        var token = localStorage.getItem(TOKEN_KEY);
        var exp = parseInt(localStorage.getItem(TOKEN_EXP_KEY) || '0', 10);
        if (!token || Date.now() > exp) return null;
        return token;
    };

    // Public: start Entra sign-in via popup (avoids full-page redirect state issues)
    window.sandboxSignIn = function () {
        var inst = _getMsal();
        if (!inst) {
            if (typeof showToast === 'function') showToast('Sign-in unavailable: MSAL failed to load', 'error');
            else console.error('[auth] MSAL library not available');
            return;
        }
        _setLoginStatus('Opening sign-in window…');
        _setLoginBtnEnabled(false);
        inst.loginPopup({ scopes: ['openid', 'profile'] })
            .then(function (result) {
                if (result && result.idToken) {
                    _storeToken(result.idToken, result.account);
                } else if (result && result.account) {
                    _updateAuthUI(result.account);
                } else {
                    _setLoginStatus('Sign-in did not return a token. Try again.');
                    _setLoginBtnEnabled(true);
                }
            })
            .catch(function (e) {
                var msg = (e && (e.errorDescription || e.message)) || 'Unknown error';
                console.error('[sandbox-auth] loginPopup failed:', msg);
                _setLoginStatus('Sign-in failed: ' + msg);
                _setLoginBtnEnabled(true);
            });
    };

    // Public: acquire an ARM management token (https://management.azure.com)
    // Returns a Promise<string> resolving to an access token.
    window.sandboxGetArmToken = async function () {
        var inst = _getMsal();
        if (!inst) throw new Error('MSAL not available');
        var accounts = inst.getAllAccounts();
        if (!accounts.length) throw new Error('Not signed in to Azure — use Sign In first');
        var req = {
            scopes: ['https://management.azure.com/user_impersonation'],
            account: accounts[0],
        };
        try {
            var r = await inst.acquireTokenSilent(req);
            return r.accessToken;
        } catch (e) {
            var r2 = await inst.acquireTokenPopup(req);
            return r2.accessToken;
        }
    };

    // Public: sign out
    window.sandboxSignOut = function () {
        localStorage.removeItem(TOKEN_KEY);
        localStorage.removeItem(TOKEN_EXP_KEY);
        var inst = _getMsal();
        if (inst) {
            try { inst.logoutRedirect({ postLogoutRedirectUri: window.location.origin + '/' }); }
            catch (e) { window.location.reload(); }
        } else {
            window.location.reload();
        }
    };

    // Fetch interceptor — inject Authorization header for /api/ calls
    var _origFetch = window.fetch.bind(window);
    window.fetch = function (url, opts) {
        if (typeof url === 'string' && url.indexOf('/api/') !== -1) {
            var token = window.sandboxGetToken();
            if (token) {
                opts = Object.assign({}, opts || {});
                opts.headers = Object.assign({}, opts.headers || {}, { 'Authorization': 'Bearer ' + token });
            }
        }
        return _origFetch(url, opts);
    };

    // ---- Auth UI helpers ----

    function _initials(account) {
        var name = (account && (account.name || account.username)) || 'U';
        return name.trim().split(/\s+/).map(function (p) { return p[0] || ''; }).slice(0, 2).join('').toUpperCase() || 'U';
    }

    function _setLoginStatus(msg) {
        var el = document.getElementById('loginStatus');
        if (el) el.textContent = msg || '';
    }

    function _setLoginBtnEnabled(enabled) {
        var btn = document.getElementById('loginBtn');
        if (!btn) return;
        btn.disabled = !enabled;
        btn.style.opacity = enabled ? '1' : '0.6';
        btn.style.cursor = enabled ? 'pointer' : 'default';
    }

    function _showLoginOverlay() {
        var overlay = document.getElementById('loginOverlay');
        if (overlay) overlay.style.display = 'flex';
    }

    function _hideLoginOverlay() {
        var overlay = document.getElementById('loginOverlay');
        if (overlay) overlay.style.display = 'none';
    }

    function _updateAuthUI(account) {
        var topbarAvatar = document.querySelector('.topbar-avatar');
        if (account) {
            _hideLoginOverlay();
            if (topbarAvatar) {
                topbarAvatar.innerHTML =
                    '<div style="width:32px;height:32px;background:#0078D4;color:#fff;border-radius:50%;display:flex;' +
                    'align-items:center;justify-content:center;font-size:12px;font-weight:600;cursor:pointer;" ' +
                    'title="' + escHtml(account.name || account.username || '') + ' — click to sign out" ' +
                    'onclick="sandboxSignOut()">' + escHtml(_initials(account)) + '</div>';
            }
        } else {
            _showLoginOverlay();
            if (topbarAvatar) {
                topbarAvatar.innerHTML =
                    '<button onclick="sandboxSignIn()" style="background:transparent;border:none;cursor:pointer;' +
                    'color:#fff;font-size:12px;white-space:nowrap;padding:4px 8px;" title="Sign in">' +
                    '<img src="azure/icons/fluent/person.svg" class="az-icon icon-topbar" alt="" draggable="false" ' +
                    'style="vertical-align:middle;margin-right:4px;">Sign in</button>';
            }
        }
    }

    function escHtml(s) {
        return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function _storeToken(idToken, account) {
        localStorage.setItem(TOKEN_KEY, idToken);
        localStorage.setItem(TOKEN_EXP_KEY, String(Date.now() + 55 * 60 * 1000));
        console.log('[sandbox-auth] Token stored for', (account && account.username) || 'unknown');
        _updateAuthUI(account || null);
    }

    // ---- Page load: clear any stale redirect state, then check stored token ----

    window.addEventListener('DOMContentLoaded', function () {
        var inst = _getMsal();
        if (!inst) {
            console.warn('[sandbox-auth] MSAL not loaded — showing sign-in overlay');
            _updateAuthUI(null);
            return;
        }

        // Always call handleRedirectPromise to flush any lingering redirect state.
        // With loginPopup this will resolve to null immediately.
        inst.handleRedirectPromise().then(function (result) {
            // If a redirect token came back (e.g. from a previous loginRedirect session), use it.
            if (result && result.idToken) {
                _storeToken(result.idToken, result.account);
                return;
            }

            // Check stored token (set by loginPopup success)
            if (window.sandboxGetToken()) {
                var accounts = inst.getAllAccounts();
                _updateAuthUI(accounts[0] || { name: 'Authenticated', username: '' });
                return;
            }

            // Try silent refresh for existing MSAL sessions
            var accounts = inst.getAllAccounts();
            if (accounts.length === 0) {
                _updateAuthUI(null);
                return;
            }
            _setLoginStatus('Signing in…');
            _setLoginBtnEnabled(false);
            inst.acquireTokenSilent({ scopes: ['openid', 'profile'], account: accounts[0] })
                .then(function (r) {
                    if (r && r.idToken) {
                        _storeToken(r.idToken, r.account || accounts[0]);
                    } else {
                        _updateAuthUI(accounts[0]);
                    }
                })
                .catch(function (e) {
                    console.warn('[sandbox-auth] Silent refresh failed:', e.message);
                    _updateAuthUI(null);
                });
        }).catch(function (err) {
            console.warn('[sandbox-auth] handleRedirectPromise error (non-fatal):', err.message);
            // Still check stored token in case popup already succeeded
            if (window.sandboxGetToken()) {
                var accounts = inst.getAllAccounts();
                _updateAuthUI(accounts[0] || { name: 'Authenticated', username: '' });
            } else {
                _updateAuthUI(null);
            }
        });
    });

})();
