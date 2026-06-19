import type { Configuration, PopupRequest } from '@azure/msal-browser';

// Entra ID (Azure AD) configuration is sourced from Vite build-time env vars.
// When the client/tenant IDs are not provided the app falls back to the
// token-only sign-in flow (ENTRA_ENABLED = false).
const clientId = import.meta.env.VITE_ENTRA_CLIENT_ID ?? '';
const tenantId = import.meta.env.VITE_ENTRA_TENANT_ID ?? '';
const redirectUri = import.meta.env.VITE_ENTRA_REDIRECT_URI ?? window.location.origin;

export const ENTRA_ENABLED = clientId.trim() !== '' && tenantId.trim() !== '';

export const msalConfig: Configuration = {
  auth: {
    clientId,
    authority: `https://login.microsoftonline.com/${tenantId}`,
    redirectUri,
  },
  cache: {
    cacheLocation: 'sessionStorage',
  },
};

export const loginRequest: PopupRequest = {
  scopes: ['User.Read'],
};
