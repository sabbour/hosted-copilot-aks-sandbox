import { useState, useEffect, useRef } from 'react';
import { BrowserRouter, NavLink, Route, Routes, Navigate } from 'react-router-dom';
import { PublicClientApplication, InteractionStatus } from '@azure/msal-browser';
import { MsalProvider, useMsal } from '@azure/msal-react';
import { ENTRA_ENABLED, msalConfig } from './auth/msalConfig';
import {
  FluentProvider,
  Text,
  makeStyles,
  tokens,
  createLightTheme,
  Button,
  type BrandVariants,
} from '@fluentui/react-components';

// Azure Portal brand palette — #0078D4 base
const azureBrand: BrandVariants = {
  10: '#020408', 20: '#0A1929', 30: '#0D2B47', 40: '#0F3D66', 50: '#114F87',
  60: '#1261A7', 70: '#1472C6', 80: '#0078D4', 90: '#2B8AD9', 100: '#479CDE',
  110: '#62AEE3', 120: '#7DC0E8', 130: '#98D1ED', 140: '#B3E2F2', 150: '#CEF3F7',
  160: '#E9FBFF',
};
const azureTheme = createLightTheme(azureBrand);
import {
  PeopleTeamRegular,
  ListBarRegular,
  ShieldCheckmarkRegular,
  ServerRegular,
  PlugConnectedRegular,
  SignOutRegular,
} from '@fluentui/react-icons';
import { SessionsPage } from './pages/SessionsPage';
import { AllowlistPage } from './pages/AllowlistPage';
import { AuditPage } from './pages/AuditPage';
import { PoolPage } from './pages/PoolPage';
import { ConnectPage } from './pages/ConnectPage';
import { SignInPage } from './pages/SignInPage';
import { clearToken, setToken } from './api/adminClient';

// MSAL instance is created once at module load. It is only used when Entra is
// enabled (VITE_ENTRA_CLIENT_ID + VITE_ENTRA_TENANT_ID are set at build time).
const msalInstance = ENTRA_ENABLED ? new PublicClientApplication(msalConfig) : null;

const NAV_WIDTH = '220px';
const TOPBAR_HEIGHT = '48px';

const useStyles = makeStyles({
  root: {
    display: 'flex',
    flexDirection: 'column',
    minHeight: '100vh',
    backgroundColor: '#f3f2f1',
  },
  topbar: {
    height: TOPBAR_HEIGHT,
    backgroundColor: '#1b1a19',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingLeft: tokens.spacingHorizontalXL,
    paddingRight: tokens.spacingHorizontalM,
    flexShrink: 0,
  },
  brand: {
    display: 'flex',
    alignItems: 'center',
    gap: tokens.spacingHorizontalS,
  },
  brandLogo: {
    color: '#ffffff',
    fontSize: '20px',
    fontWeight: 600,
    marginRight: tokens.spacingHorizontalXS,
  },
  brandName: {
    color: '#ffffff',
    fontWeight: tokens.fontWeightSemibold,
    fontSize: tokens.fontSizeBase400,
  },
  brandSub: {
    color: 'rgba(255,255,255,0.55)',
    fontSize: tokens.fontSizeBase200,
    marginLeft: tokens.spacingHorizontalXS,
  },
  body: {
    display: 'flex',
    flex: 1,
    overflow: 'hidden',
  },
  sidebar: {
    width: NAV_WIDTH,
    backgroundColor: '#252423',
    borderRight: '1px solid #3b3a39',
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
    padding: `${tokens.spacingVerticalM} 0`,
    flexShrink: 0,
  },
  navSectionLabel: {
    color: 'rgba(255,255,255,0.45)',
    fontSize: tokens.fontSizeBase100,
    fontWeight: tokens.fontWeightSemibold,
    textTransform: 'uppercase',
    letterSpacing: '0.06em',
    padding: `${tokens.spacingVerticalXS} ${tokens.spacingHorizontalL}`,
    marginTop: tokens.spacingVerticalS,
  },
  navItem: {
    display: 'flex',
    alignItems: 'center',
    gap: tokens.spacingHorizontalS,
    padding: `8px ${tokens.spacingHorizontalL}`,
    color: 'rgba(255,255,255,0.75)',
    textDecoration: 'none',
    fontSize: tokens.fontSizeBase300,
    borderRadius: 0,
    borderLeft: '3px solid transparent',
    ':hover': {
      backgroundColor: 'rgba(255,255,255,0.08)',
      color: '#ffffff',
    },
  },
  navItemActive: {
    color: '#ffffff',
    backgroundColor: 'rgba(0,120,212,0.25)',
    borderLeft: '3px solid #0078D4',
    fontWeight: tokens.fontWeightSemibold,
    ':hover': {
      backgroundColor: 'rgba(0,120,212,0.35)',
    },
  },
  main: {
    flex: 1,
    overflow: 'auto',
    padding: `${tokens.spacingVerticalXXL} ${tokens.spacingHorizontalXXL}`,
    backgroundColor: '#f3f2f1',
  },
  pageTitle: {
    fontWeight: tokens.fontWeightSemibold,
    fontSize: tokens.fontSizeBase500,
    marginBottom: tokens.spacingVerticalL,
    display: 'block',
    color: '#323130',
  },
  signOutBtn: {
    color: 'rgba(255,255,255,0.8)',
  },
});

interface NavItemDef {
  to: string;
  label: string;
  icon: React.ReactNode;
}

const NAV_ITEMS: NavItemDef[] = [
  { to: '/admin/sessions', label: 'Sessions', icon: <PeopleTeamRegular /> },
  { to: '/admin/allowlist', label: 'Allowlist', icon: <ShieldCheckmarkRegular /> },
  { to: '/admin/audit', label: 'Audit Log', icon: <ListBarRegular /> },
  { to: '/admin/pool', label: 'Pool Status', icon: <ServerRegular /> },
  { to: '/admin/connect', label: 'Connect', icon: <PlugConnectedRegular /> },
];

const PAGE_TITLES: Record<string, string> = {
  '/admin/sessions': 'Sessions',
  '/admin/allowlist': 'Allowlist',
  '/admin/audit': 'Audit Log',
  '/admin/pool': 'Pool Status',
  '/admin/connect': 'Connect',
};

function Shell({ onSignOut }: { onSignOut: () => void }) {
  const styles = useStyles();
  const path = window.location.pathname;
  const title = PAGE_TITLES[path] ?? 'Admin';

  return (
    <div className={styles.root}>
      <header className={styles.topbar}>
        <div className={styles.brand}>
          <span className={styles.brandLogo}>⬡</span>
          <Text style={{ color: 'rgba(255,255,255,0.55)', fontSize: '14px', marginRight: '4px' }}>Microsoft Azure</Text>
          <Text style={{ color: 'rgba(255,255,255,0.3)', fontSize: '14px', marginRight: '4px' }}>|</Text>
          <Text className={styles.brandName}>Copilot Sandbox Manager</Text>
        </div>
        <Button
          appearance="subtle"
          icon={<SignOutRegular />}
          className={styles.signOutBtn}
          onClick={onSignOut}
        >
          Sign out
        </Button>
      </header>
      <div className={styles.body}>
        <nav className={styles.sidebar} aria-label="Admin navigation">
          <Text className={styles.navSectionLabel}>Management</Text>
          {NAV_ITEMS.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              className={({ isActive }) =>
                `${styles.navItem}${isActive ? ` ${styles.navItemActive}` : ''}`
              }
            >
              {item.icon}
              {item.label}
            </NavLink>
          ))}
        </nav>
        <main className={styles.main}>
          <Text className={styles.pageTitle}>{title}</Text>
          <Routes>
            <Route path="/admin/" element={<Navigate to="/admin/sessions" replace />} />
            <Route path="/admin/sessions" element={<SessionsPage />} />
            <Route path="/admin/allowlist" element={<AllowlistPage />} />
            <Route path="/admin/audit" element={<AuditPage />} />
            <Route path="/admin/pool" element={<PoolPage />} />
            <Route path="/admin/connect" element={<ConnectPage />} />
            <Route path="*" element={<Navigate to="/admin/sessions" replace />} />
          </Routes>
        </main>
      </div>
    </div>
  );
}

// Detects when MSAL completes a redirect login and auto-signs in.
// Rendered inside MsalProvider so useMsal() is available.
function AuthRedirectHandler({ onSignIn }: { onSignIn: () => void }) {
  const { instance, inProgress, accounts } = useMsal();
  const handled = useRef(false);

  useEffect(() => {
    if (handled.current) return;
    if (inProgress !== InteractionStatus.None) return;
    if (accounts.length === 0) return;

    handled.current = true;
    instance
      .acquireTokenSilent({ account: accounts[0], scopes: ['openid', 'profile', 'User.Read'] })
      .then((result) => {
        setToken(result.idToken);
        onSignIn();
      })
      .catch((err) => {
        console.warn('[MSAL] silent token failed after redirect:', err);
      });
  }, [inProgress, accounts, instance, onSignIn]);

  return null;
}

function App() {
  const [signedIn, setSignedIn] = useState(() => {
    return !!sessionStorage.getItem('copilot_admin_token');
  });

  const handleSignOut = () => {
    clearToken();
    if (msalInstance) {
      const account = msalInstance.getActiveAccount() ?? msalInstance.getAllAccounts()[0];
      if (account) {
        void msalInstance.logoutPopup({ account }).catch(() => undefined);
      }
    }
    setSignedIn(false);
  };

  const content = (
    <FluentProvider theme={azureTheme}>
      <BrowserRouter>
        {signedIn ? (
          <Shell onSignOut={handleSignOut} />
        ) : (
          <SignInPage onSignIn={() => setSignedIn(true)} />
        )}
      </BrowserRouter>
    </FluentProvider>
  );

  if (msalInstance) {
    return (
      <MsalProvider instance={msalInstance}>
        <AuthRedirectHandler onSignIn={() => setSignedIn(true)} />
        {content}
      </MsalProvider>
    );
  }

  return content;
}

export default App;

