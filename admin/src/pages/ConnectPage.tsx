import {
  Text,
  Title2,
  Card,
  makeStyles,
  tokens,
} from '@fluentui/react-components';

const useStyles = makeStyles({
  page: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spacingVerticalL,
    maxWidth: '640px',
  },
  card: {
    padding: tokens.spacingVerticalL,
  },
  codeBlock: {
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    backgroundColor: tokens.colorNeutralBackground3,
    borderRadius: tokens.borderRadiusMedium,
    padding: `${tokens.spacingVerticalS} ${tokens.spacingHorizontalM}`,
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-all',
  },
  label: {
    color: tokens.colorNeutralForeground2,
    fontSize: tokens.fontSizeBase300,
    fontWeight: tokens.fontWeightSemibold,
    marginBottom: tokens.spacingVerticalXS,
    display: 'block',
  },
  fieldGroup: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spacingVerticalS,
  },
});

export function ConnectPage() {
  const styles = useStyles();

  const apiBase = `${window.location.protocol}//${window.location.host}/api`;

  return (
    <div className={styles.page}>
      <Title2>Connect</Title2>
      <Card className={styles.card}>
        <div className={styles.fieldGroup}>
          <Text className={styles.label}>Admin API base URL</Text>
          <div className={styles.codeBlock}>{apiBase}</div>

          <Text className={styles.label}>Authentication</Text>
          <Text>
            All API requests require an{' '}
            <code>Authorization: Bearer &lt;token&gt;</code> header.
            Set your token via the sign-in prompt.
          </Text>

          <Text className={styles.label}>Example — list sessions</Text>
          <div className={styles.codeBlock}>{`curl -H "Authorization: Bearer <token>" \\
  ${apiBase}/sessions`}</div>

          <Text className={styles.label}>Example — add to allowlist</Text>
          <div className={styles.codeBlock}>{`curl -X POST \\
  -H "Authorization: Bearer <token>" \\
  -H "Content-Type: application/json" \\
  -d '{"login":"octocat"}' \\
  ${apiBase}/allowlist`}</div>
        </div>
      </Card>
    </div>
  );
}
