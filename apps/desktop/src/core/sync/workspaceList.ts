/**
 * The workspace list of a personal profile: which workspaces and folders exist.
 * Exchanged before the workspaces themselves. A row is unsent when it differs
 * from `base_json`, the version last seen on the server.
 */
import type { ProfileWorkspace } from '@syncrohws/shared-types';
import { getDB } from '../db';
import { eventBus } from '../events';
import { trpcMutation } from './http';

const FIELDS = [
  'name',
  'description',
  'icon',
  'color',
  'parent_id',
  'sort_order',
  'deleted_at',
] as const;

type Row = ProfileWorkspace & { revision: number };
type LocalRow = Row & { base_json: string | null };

const base = (row: LocalRow): Row | null =>
  row.base_json ? (JSON.parse(row.base_json) as Row) : null;

const unsent = (row: LocalRow): boolean => {
  const was = base(row);
  return !was || FIELDS.some((f) => was[f] !== row[f]);
};

/** Fields changed here stay; all others follow the server. */
function merge(local: LocalRow, remote: Row): Row {
  const was = base(local);
  const out = { ...remote } as unknown as Record<string, unknown>;
  for (const f of FIELDS) {
    if (was ? was[f] !== local[f] : false) out[f] = local[f];
  }
  return out as unknown as Row;
}

export async function syncWorkspaceList(
  target: { serverUrl: string; token: string },
  signal?: AbortSignal,
): Promise<void> {
  const db = getDB();
  let changed = false;
  // A second round sends what had to be merged in the first.
  for (let round = 0; round < 2; round += 1) {
    const rows = await db.select<LocalRow[]>(`SELECT * FROM workspaces`);
    const send = rows.filter(unsent).map(({ revision, base_json: _base, ...row }) => ({
      ...row,
      base_revision: revision,
    }));
    if (round > 0 && send.length === 0) break;

    const result = await trpcMutation<{ workspaces: Row[] }>(
      target.serverUrl,
      target.token,
      'sync.workspaceList',
      { workspaces: send },
    );
    signal?.throwIfAborted();
    // The profile was switched while waiting.
    if (getDB() !== db) return;

    const known = new Map(rows.map((r) => [r.id, r]));
    for (const remote of result.workspaces) {
      const local = known.get(remote.id);
      if (local && remote.revision <= local.revision) continue;
      const row = local ? merge(local, remote) : remote;
      changed ||= !local || FIELDS.some((f) => local[f] !== row[f]);
      const values = [...FIELDS.map((f) => row[f]), row.updated_at, remote.revision, JSON.stringify(remote)];
      const columns = [...FIELDS, 'updated_at', 'revision', 'base_json'];
      if (local) {
        // Not if it was edited while the request was running.
        await db.execute(
          `UPDATE workspaces SET ${columns.map((c) => `${c} = ?`).join(', ')}
            WHERE id = ? AND updated_at = ?`,
          [...values, remote.id, local.updated_at],
        );
      } else {
        await db.execute(
          `INSERT OR IGNORE INTO workspaces (${columns.join(', ')}, id, created_at)
           VALUES (${columns.map(() => '?').join(', ')}, ?, ?)`,
          [...values, remote.id, remote.created_at],
        );
      }
    }
  }
  if (changed) eventBus.emit('workspaces:synced', undefined);
}
