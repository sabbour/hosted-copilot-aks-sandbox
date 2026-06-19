import { useEffect, useState } from 'react';
import {
  Spinner,
  MessageBar,
  MessageBarBody,
  Table,
  TableHeader,
  TableHeaderCell,
  TableBody,
  TableRow,
  TableCell,
  TableCellLayout,
  makeStyles,
  tokens,
} from '@fluentui/react-components';
import { getAuditLog, type AuditEntry } from '../api/adminClient';

const useStyles = makeStyles({
  page: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spacingVerticalL,
  },
  tableWrap: {
    backgroundColor: tokens.colorNeutralBackground1,
    borderRadius: tokens.borderRadiusMedium,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    overflow: 'hidden',
  },
  mono: {
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
  },
});

export function AuditPage() {
  const styles = useStyles();
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    getAuditLog()
      .then(setEntries)
      .catch((e: unknown) => setError(String(e)))
      .finally(() => setLoading(false));
  }, []);

  if (loading) return <Spinner label="Loading audit log…" />;
  if (error) return (
    <MessageBar intent="error">
      <MessageBarBody>{error}</MessageBarBody>
    </MessageBar>
  );

  return (
    <div className={styles.page}>
      <div className={styles.tableWrap}>
        <Table aria-label="Audit log">
          <TableHeader>
            <TableRow>
              <TableHeaderCell>Timestamp</TableHeaderCell>
              <TableHeaderCell>Event</TableHeaderCell>
              <TableHeaderCell>Login</TableHeaderCell>
              <TableHeaderCell>Session</TableHeaderCell>
              <TableHeaderCell>IP</TableHeaderCell>
            </TableRow>
          </TableHeader>
          <TableBody>
            {entries.map((e, i) => (
              <TableRow key={i}>
                <TableCell><TableCellLayout><span className={styles.mono}>{new Date(e.ts).toLocaleString()}</span></TableCellLayout></TableCell>
                <TableCell><TableCellLayout>{e.event}</TableCellLayout></TableCell>
                <TableCell><TableCellLayout>{e.login ?? '—'}</TableCellLayout></TableCell>
                <TableCell><TableCellLayout><span className={styles.mono}>{e.session_id ? e.session_id.slice(0, 12) + '…' : '—'}</span></TableCellLayout></TableCell>
                <TableCell><TableCellLayout><span className={styles.mono}>{e.ip ?? '—'}</span></TableCellLayout></TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
