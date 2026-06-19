// ========================================
// Azure REST API Client Base — Framework
// Reusable authenticated ARM REST client.
// Domain prototypes extend via createAzureApiClient().
// ========================================
(function() {
    'use strict';

    /**
     * Create a reusable Azure API client.
     * @param {object}   config
     * @param {function} config.getToken          - Async function returning a Bearer token
     * @param {string}   [config.apiBase='https://management.azure.com'] - ARM base URL
     * @param {string}   [config.apiVersionSubs='2022-12-01']  - API version for subscriptions
     * @param {number}   [config.maxPages=50]     - Max pagination pages
     * @returns {object} API client with authedFetch, fetchAllPages, listSubscriptions, listResourceGroups
     */
    window.createAzureApiClient = function(config) {
        config = config || {};

        var _apiBase = config.apiBase || 'https://management.azure.com';
        var _apiVersionSubs = config.apiVersionSubs || '2022-12-01';
        var _maxPages = config.maxPages || 50;

        /**
         * Authenticated fetch wrapper with Bearer token injection.
         */
        async function authedFetch(url, options) {
            console.log('[azure-api-base] authedFetch:', url);
            var token = await config.getToken();
            console.log('[azure-api-base] Token acquired, length:', token ? token.length : 0);
            var opts = options || {};
            opts.headers = Object.assign({}, opts.headers || {}, {
                'Authorization': 'Bearer ' + token,
                'Content-Type': 'application/json'
            });
            var resp;
            try {
                resp = await fetch(url, opts);
            } catch (networkErr) {
                console.error('[azure-api-base] Network error fetching', url, ':', networkErr.message);
                throw new Error('Network error calling Azure API: ' + networkErr.message + '. Check CORS and connectivity.');
            }
            console.log('[azure-api-base] Response:', resp.status, resp.statusText, 'for', url);
            if (resp.status === 401) {
                throw new Error('Authentication expired. Please sign in again.');
            }
            if (!resp.ok) {
                var body;
                try { body = await resp.json(); } catch(e) { body = {}; }
                var msg = (body.error && body.error.message) || resp.statusText || ('HTTP ' + resp.status);
                console.error('[azure-api-base] API error:', resp.status, msg);
                throw new Error(msg);
            }
            return resp.json();
        }

        /**
         * Fetch all pages of a paginated ARM response.
         */
        async function fetchAllPages(url) {
            var allValues = [];
            var nextLink = url;
            var page = 0;
            while (nextLink && page < _maxPages) {
                console.log('[azure-api-base] Fetching page', page, ':', nextLink.substring(0, 120));
                var data = await authedFetch(nextLink);
                if (data.value && data.value.length > 0) {
                    allValues = allValues.concat(data.value);
                    console.log('[azure-api-base] Page', page, 'returned', data.value.length, 'items (total:', allValues.length + ')');
                } else {
                    console.log('[azure-api-base] Page', page, 'returned 0 items — stopping pagination');
                    break;
                }
                nextLink = data.nextLink || null;
                page++;
            }
            if (page >= _maxPages) {
                console.warn('[azure-api-base] Hit MAX_PAGES limit (' + _maxPages + ') — possible pagination loop');
            }
            console.log('[azure-api-base] fetchAllPages complete:', allValues.length, 'total items in', page, 'pages');
            return allValues;
        }

        /**
         * List all subscriptions the user has access to.
         */
        async function listSubscriptions() {
            return fetchAllPages(
                _apiBase + '/subscriptions?api-version=' + _apiVersionSubs
            );
        }

        /**
         * List resource groups in a subscription.
         */
        async function listResourceGroups(subscriptionId) {
            return fetchAllPages(
                _apiBase + '/subscriptions/' + encodeURIComponent(subscriptionId) +
                '/resourcegroups?api-version=' + _apiVersionSubs
            );
        }

        return {
            authedFetch: authedFetch,
            fetchAllPages: fetchAllPages,
            listSubscriptions: listSubscriptions,
            listResourceGroups: listResourceGroups,
            getApiBase: function() { return _apiBase; }
        };
    };
})();
