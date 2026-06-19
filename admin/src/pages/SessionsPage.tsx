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
  Badge,
  Button,
  makeStyles,
  tokens,
} from '@fluentui/react-components';
import { getSessions, killSession, type Session } from '../api/adminClient';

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
});

export function SessionsPage() {
  const styles = useStyles();
  const [sessions, setSessions] = useState<Session[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = () => {
    setLoading(true);
    setError(null);
    getSessions()
      .then(setSessions)
      .catch((e: unknown) => setError(String(e)))
      .finally(() => setLoading(false));
  };

  useEffect(load, []);

  const handleKill = (id: string) => {
    killSession(id).then(load).catch((e: unknown) => setError(String(e)));
  };

  if (loading) return <Spinner label="Loading sessions…" />;
  if (error) return (
    <MessageBar intent="error">
      <MessageBarBody>{error}</MessageBarBody>
    </MessageBar>
  );

  return (
    <div className={styles.page}>
      <div className={styles.tableWrap}>
        <Table aria-label="Active sessions">
          <TableHeader>
            <TableRow>
              <TableHeaderCell>Session ID</TableHeaderCell>
              <TableHeaderCell>Owner</TableHeaderCell>
              <TableHeaderCell>Repo / Branch</TableHeaderCell>
              <TableHeaderCell>Started</TableHeaderCell>
              <TableHeaderCell>Status</TableHeaderCell>
              <TableHeaderCell>Actions</TableHeaderCell>
            </TableRow>
          </TableHeader>
          <TableBody>
            {sessions.map((s) => (
              <TableRow key={s.session_id}>
                <TableCell><TableCellLayout>{s.session_id.slice(0, 12)}…</TableCellLayout></TableCell>
                <TableCell><TableCellLayout>{s.owner_login ?? '—'}</TableCellLayout></TableCell>
                <TableCell><TableCellLayout>{s.repo} @ {s.branch}</TableCellLayout></TableCell>
                <TableCell><TableCellLayout>{new Date(s.started_at).toLocaleString()}</TableCellLayout></TableCell>
                <TableCell>
                  <TableCellLayout>
                    <Badge appearance="filled" color={s.status === 'active' ? 'success' : 'subtle'}>
                      {s.status}
                    </Badge>
                  </TableCellLayout>
                </TableCell>
                <TableCell>
                  <TableCellLayout>
                    {s.status === 'active' && (
                      <Button appearance="subtle" size="small" onClick={() => handleKill(s.session_id)}>
                        Kill
                      </Button>
                    )}
                  </TableCellLayout>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
