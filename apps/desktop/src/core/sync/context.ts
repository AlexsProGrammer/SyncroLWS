/** What one sync cycle works on. Fixed when the cycle starts. */
import type { WorkspaceHandle } from '../db';

export interface SyncContext extends WorkspaceHandle {
  serverUrl: string;
  token: string;
  /** Aborted on a workspace or profile switch and on sign-out. */
  signal: AbortSignal;
  /** True if this workspace is the one shown in the UI right now. */
  isOpen: () => boolean;
  /** Viewers and removed members only download. */
  downloadOnly?: boolean;
}

export async function readMeta(ws: WorkspaceHandle, key: string): Promise<string | null> {
  const rows = await ws.db.select<{ value: string }[]>(
    `SELECT value FROM sync_meta WHERE key = ?`,
    [key],
  );
  return rows[0]?.value ?? null;
}

export const writeMeta = (key: string, value: string) => ({
  sql: `INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)`,
  params: [key, value],
});

export async function readCursor(ws: WorkspaceHandle, serverUrl: string): Promise<number> {
  const rows = await ws.db.select<{ last_pull_revision: number }[]>(
    `SELECT last_pull_revision FROM sync_state WHERE server_url = ? LIMIT 1`,
    [serverUrl],
  );
  return rows[0]?.last_pull_revision ?? 0;
}

/** Insert or update the `sync_state` row of one server. */
export function cursorStatement(
  serverUrl: string,
  patch: {
    last_pull_revision?: number;
    last_pulled_at?: string;
    last_pushed_at?: string;
    last_error?: string | null;
  },
) {
  const entries = Object.entries({ ...patch, updated_at: new Date().toISOString() });
  const columns = entries.map(([column]) => column);
  return {
    sql: `INSERT INTO sync_state (server_url, ${columns.join(', ')})
          VALUES (?, ${columns.map(() => '?').join(', ')})
          ON CONFLICT(server_url) DO UPDATE SET
            ${columns.map((c) => `${c} = excluded.${c}`).join(', ')}`,
    params: [serverUrl, ...entries.map(([, value]) => value)],
  };
}
