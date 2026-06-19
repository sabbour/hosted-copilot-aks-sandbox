import { useEffect, useState } from 'react';
import {
  Spinner,
  MessageBar,
  MessageBarBody,
  Card,
  CardHeader,
  Text,
  Badge,
  makeStyles,
  tokens,
} from '@fluentui/react-components';
import { getPoolStatus, type PoolStatus } from '../api/adminClient';

const useStyles = makeStyles({
  page: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spacingVerticalL,
  },
  cards: {
    display: 'flex',
    gap: tokens.spacingHorizontalL,
    flexWrap: 'wrap',
  },
  card: {
    minWidth: '160px',
    flex: '1 1 160px',
  },
  stat: {
    fontSize: tokens.fontSizeHero700,
    fontWeight: tokens.fontWeightSemibold,
    color: tokens.colorBrandForeground1,
    lineHeight: '1',
  },
  label: {
    color: tokens.colorNeutralForeground2,
    fontSize: tokens.fontSizeBase300,
  },
  imageRow: {
    display: 'flex',
    alignItems: 'center',
    gap: tokens.spacingHorizontalS,
  },
});

export function PoolPage() {
  const styles = useStyles();
  const [pool, setPool] = useState<PoolStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    getPoolStatus()
      .then(setPool)
      .catch((e: unknown) => setError(String(e)))
      .finally(() => setLoading(false));
  }, []);

  if (loading) return <Spinner label="Loading pool status…" />;
  if (error) return (
    <MessageBar intent="error">
      <MessageBarBody>{error}</MessageBarBody>
    </MessageBar>
  );
  if (!pool) return null;

  return (
    <div className={styles.page}>
      {pool.image && (
        <div className={styles.imageRow}>
          <Text className={styles.label}>Image:</Text>
          <Badge appearance="outline">{pool.image}</Badge>
        </div>
      )}
      <div className={styles.cards}>
        <Card className={styles.card}>
          <CardHeader header={<Text className={styles.label}>Warm</Text>} />
          <Text className={styles.stat}>{pool.warm}</Text>
        </Card>
        <Card className={styles.card}>
          <CardHeader header={<Text className={styles.label}>Active</Text>} />
          <Text className={styles.stat}>{pool.active}</Text>
        </Card>
        <Card className={styles.card}>
          <CardHeader header={<Text className={styles.label}>Pending</Text>} />
          <Text className={styles.stat}>{pool.pending}</Text>
        </Card>
      </div>
    </div>
  );
}
