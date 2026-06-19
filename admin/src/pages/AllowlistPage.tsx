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
  Button,
  Input,
  makeStyles,
  tokens,
  Label,
} from '@fluentui/react-components';
import { getAllowlist, addAllowlistEntry, removeAllowlistEntry, type AllowlistEntry } from '../api/adminClient';

const useStyles = makeStyles({
  page: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spacingVerticalL,
  },
  addRow: {
    display: 'flex',
    gap: tokens.spacingHorizontalS,
    alignItems: 'flex-end',
  },
  addField: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spacingVerticalXS,
  },
  tableWrap: {
    backgroundColor: tokens.colorNeutralBackground1,
    borderRadius: tokens.borderRadiusMedium,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    overflow: 'hidden',
  },
});

export function AllowlistPage() {
  const styles = useStyles();
  const [entries, setEntries] = useState<AllowlistEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [newLogin, setNewLogin] = useState('');

  const load = () => {
    setLoading(true);
    setError(null);
    getAllowlist()
      .then(setEntries)
      .catch((e: unknown) => setError(String(e)))
      .finally(() => setLoading(false));
  };

  useEffect(load, []);

  const handleAdd = () => {
    if (!newLogin.trim()) return;
    addAllowlistEntry(newLogin.trim())
      .then(() => { setNewLogin(''); load(); })
      .catch((e: unknown) => setError(String(e)));
  };

  const handleRemove = (login: string) => {
    removeAllowlistEntry(login).then(load).catch((e: unknown) => setError(String(e)));
  };

  if (loading) return <Spinner label="Loading allowlist…" />;

  return (
    <div className={styles.page}>
      {error && (
        <MessageBar intent="error">
          <MessageBarBody>{error}</MessageBarBody>
        </MessageBar>
      )}
      <div className={styles.addRow}>
        <div className={styles.addField}>
          <Label htmlFor="new-login">GitHub login</Label>
          <Input
            id="new-login"
            value={newLogin}
            onChange={(_, d) => setNewLogin(d.value)}
            placeholder="username"
          />
        </div>
        <Button appearance="primary" onClick={handleAdd}>Add</Button>
      </div>
      <div className={styles.tableWrap}>
        <Table aria-label="Allowlist">
          <TableHeader>
            <TableRow>
              <TableHeaderCell>GitHub Login</TableHeaderCell>
              <TableHeaderCell>Added At</TableHeaderCell>
              <TableHeaderCell>Actions</TableHeaderCell>
            </TableRow>
          </TableHeader>
          <TableBody>
            {entries.map((e) => (
              <TableRow key={e.login}>
                <TableCell><TableCellLayout>{e.login}</TableCellLayout></TableCell>
                <TableCell><TableCellLayout>{new Date(e.added_at).toLocaleString()}</TableCellLayout></TableCell>
                <TableCell>
                  <TableCellLayout>
                    <Button appearance="subtle" size="small" onClick={() => handleRemove(e.login)}>
                      Remove
                    </Button>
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
