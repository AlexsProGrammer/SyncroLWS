/**
 * Give a copied workspace database new ids and forget its sync state. The server
 * knows every id only once, so a copy with the old ids could never be uploaded.
 */
import Database from '@tauri-apps/plugin-sql';
import { invoke } from '@tauri-apps/api/core';
import type { Statement } from './db';

const TABLES = ['base_entities', 'entity_aspects', 'entity_relations', 'workspace_tools'];
const SYNC_STATE = ['sync_state', 'sync_meta', 'sync_conflicts', 'sync_rejected', 'sync_tombstones'];

export async function reidentifyWorkspace(profileId: string, workspaceId: string): Promise<void> {
  const path = await invoke<string>('create_workspace_folder', {
    profileUuid: profileId,
    workspaceUuid: workspaceId,
  });
  // Not closed: that would poison the pool for this path, see db.ts.
  const db = await Database.load(`sqlite:${path}/data.sqlite`);

  const rows: { table: string; row: Record<string, unknown> }[] = [];
  const ids = new Map<string, string>();
  const existing = await db.select<{ name: string }[]>(
    `SELECT name FROM sqlite_master WHERE type = 'table'`,
  );
  const has = (name: string): boolean => existing.some((t) => t.name === name);
  for (const table of TABLES.filter(has)) {
    for (const row of await db.select<Record<string, unknown>[]>(`SELECT * FROM ${table}`)) {
      rows.push({ table, row });
      ids.set(row['id'] as string, crypto.randomUUID());
    }
  }

  // Also inside JSON: links in descriptions, ids in aspect data.
  const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
  const renamed = (value: unknown): unknown =>
    typeof value === 'string' ? value.replace(uuid, (id) => ids.get(id) ?? id) : value;

  const statements: Statement[] = rows.map(({ table, row }) => {
    const next: Record<string, unknown> = Object.fromEntries(
      Object.entries(row).map(([column, value]) => [column, renamed(value)]),
    );
    if ('revision' in next) next['revision'] = 0;
    if ('dirty' in next) next['dirty'] = 1;
    if ('base_json' in next) next['base_json'] = null;
    const columns = Object.keys(next);
    return {
      sql: `UPDATE ${table} SET ${columns.map((c) => `"${c}" = ?`).join(', ')} WHERE id = ?`,
      params: [...columns.map((c) => next[c]), row['id']],
    };
  });
  statements.push(...SYNC_STATE.filter(has).map((table) => ({ sql: `DELETE FROM ${table}` })));

  await invoke('execute_batch', {
    profileId,
    workspaceId,
    statements: statements.map((s) => ({ sql: s.sql, params: s.params ?? [] })),
  });
}
