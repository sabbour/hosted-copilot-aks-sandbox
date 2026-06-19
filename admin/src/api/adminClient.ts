// Admin API client — all routes are under /admin/api/*
// Auth: token stored in sessionStorage, sent as Authorization: Bearer header

const TOKEN_KEY = 'copilot_admin_token';

function getToken(): string | null {
  return sessionStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string) {
  sessionStorage.setItem(TOKEN_KEY, token);
}

export function clearToken() {
  sessionStorage.removeItem(TOKEN_KEY);
}

async function apiFetch(path: string, options?: RequestInit): Promise<Response> {
  const token = getToken();
  return fetch(path, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options?.headers ?? {}),
    },
  });
}

// --- Sessions ---
export interface Session {
  session_id: string;
  task_id: string;
  owner_login?: string;
  repo: string;
  branch: string;
  started_at: string;
  status: 'active' | 'ended';
}

export async function getSessions(): Promise<Session[]> {
  const res = await apiFetch('/api/sessions');
  if (!res.ok) throw new Error(`${res.status}`);
  return res.json();
}

export async function killSession(sessionId: string): Promise<void> {
  const res = await apiFetch(`/api/sessions/${sessionId}`, { method: 'DELETE' });
  if (!res.ok) throw new Error(`${res.status}`);
}

// --- Allowlist ---
export interface AllowlistEntry {
  login: string;
  added_at: string;
}

export async function getAllowlist(): Promise<AllowlistEntry[]> {
  const res = await apiFetch('/api/allowlist');
  if (!res.ok) throw new Error(`${res.status}`);
  return res.json();
}

export async function addAllowlistEntry(login: string): Promise<void> {
  const res = await apiFetch('/api/allowlist', {
    method: 'POST',
    body: JSON.stringify({ login }),
  });
  if (!res.ok) throw new Error(`${res.status}`);
}

export async function removeAllowlistEntry(login: string): Promise<void> {
  const res = await apiFetch(`/api/allowlist/${login}`, { method: 'DELETE' });
  if (!res.ok) throw new Error(`${res.status}`);
}

// --- Audit log ---
export interface AuditEntry {
  ts: string;
  event: string;
  login?: string;
  session_id?: string;
  ip?: string;
}

export async function getAuditLog(): Promise<AuditEntry[]> {
  const res = await apiFetch('/api/audit');
  if (!res.ok) throw new Error(`${res.status}`);
  return res.json();
}

// --- Pool status ---
export interface PoolStatus {
  warm: number;
  active: number;
  pending: number;
  image?: string;
}

export async function getPoolStatus(): Promise<PoolStatus> {
  const res = await apiFetch('/api/pool');
  if (!res.ok) throw new Error(`${res.status}`);
  return res.json();
}
