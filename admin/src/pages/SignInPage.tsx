import { useState } from 'react';
import {
  Title1,
  Text,
  Button,
  Input,
  Label,
  MessageBar,
  MessageBarBody,
  makeStyles,
  tokens,
} from '@fluentui/react-components';
import { useMsal } from '@azure/msal-react';
import { setToken } from '../api/adminClient';
import { ENTRA_ENABLED, loginRequest } from '../auth/msalConfig';

const useStyles = makeStyles({
  page: {
    minHeight: '100vh',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: tokens.colorNeutralBackground2,
  },
  card: {
    backgroundColor: tokens.colorNeutralBackground1,
    borderRadius: tokens.borderRadiusLarge,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    padding: `${tokens.spacingVerticalXXL} ${tokens.spacingHorizontalXXL}`,
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spacingVerticalL,
    width: '360px',
  },
  heading: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spacingVerticalXS,
    alignItems: 'center',
    textAlign: 'center',
  },
  tagline: {
    color: tokens.colorNeutralForeground2,
    fontSize: tokens.fontSizeBase300,
  },
  field: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spacingVerticalXS,
  },
  msButton: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: tokens.spacingHorizontalS,
  },
  msLogo: {
    width: '18px',
    height: '18px',
    flexShrink: 0,
  },
});

// Inline Microsoft four-square logo so we don't depend on an external asset.
function MicrosoftLogo({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 21 21" aria-hidden="true">
      <rect x="1" y="1" width="9" height="9" fill="#f25022" />
      <rect x="11" y="1" width="9" height="9" fill="#7fba00" />
      <rect x="1" y="11" width="9" height="9" fill="#00a4ef" />
      <rect x="11" y="11" width="9" height="9" fill="#ffb900" />
    </svg>
  );
}

interface Props {
  onSignIn: () => void;
}

function TokenForm({
  onSignIn,
  autoFocus,
}: {
  onSignIn: () => void;
  autoFocus?: boolean;
}) {
  const styles = useStyles();
  const [token, setTokenInput] = useState('');
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!token.trim()) {
      setError('Please enter a token.');
      return;
    }
    setToken(token.trim());
    onSignIn();
  };

  return (
    <form className={styles.field} onSubmit={handleSubmit}>
      {error && (
        <MessageBar intent="error">
          <MessageBarBody>{error}</MessageBarBody>
        </MessageBar>
      )}
      <Label htmlFor="admin-token">Admin token</Label>
      <Input
        id="admin-token"
        type="password"
        value={token}
        onChange={(_, d) => setTokenInput(d.value)}
        placeholder="Enter admin token"
        autoFocus={autoFocus}
      />
      <Button type="submit" appearance="primary" style={{ marginTop: tokens.spacingVerticalS }}>
        Sign in
      </Button>
    </form>
  );
}

function EntraSignIn() {
  const styles = useStyles();
  const { instance } = useMsal();
  const [error, setError] = useState<string | null>(null);

  const handleMicrosoftLogin = () => {
    setError(null);
    // Use redirect flow — navigates the tab to Microsoft login and back.
    // App.tsx's AuthRedirectHandler detects the result on return and signs in.
    instance.loginRedirect({
      ...loginRequest,
      redirectUri: window.location.origin,
    }).catch(() => {
      setError('Microsoft sign-in failed to start. Please try again.');
    });
  };

  return (
    <>
      {error && (
        <MessageBar intent="error">
          <MessageBarBody>{error}</MessageBarBody>
        </MessageBar>
      )}
      <Button
        appearance="outline"
        className={styles.msButton}
        onClick={handleMicrosoftLogin}
      >
        <MicrosoftLogo className={styles.msLogo} />
        Sign in with Microsoft
      </Button>
    </>
  );
}

export function SignInPage({ onSignIn }: Props) {
  const styles = useStyles();

  return (
    <div className={styles.page}>
      <div className={styles.card}>
        <div className={styles.heading}>
          <Title1>Copilot Sandbox</Title1>
          <Text className={styles.tagline}>Admin Console</Text>
        </div>

        {ENTRA_ENABLED ? (
          <EntraSignIn />
        ) : (
          <TokenForm onSignIn={onSignIn} autoFocus />
        )}
      </div>
    </div>
  );
}
