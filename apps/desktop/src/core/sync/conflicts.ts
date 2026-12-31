/**
 * Open conflicts of a workspace and how the user resolves them. Always on the
 * workspace that is open in the UI, through a handle that cannot change under
 * our feet.
 */
import { t } from '@/i18n';
import type { AspectType } from '@syncrohws/shared-types';
import { getCurrentWorkspaceId, openWorkspaceDB, type Statement, type WorkspaceHandle } from '../db';
import { eventBus } from '../events';
import { fromLocal, readRow, TABLES, upsert, type RemoteRow, type RowKind } from './rows';

export type Choice = 'mine' | 'theirs' | 'both';

export interface Conflict {
  kind: RowKind;
  id: string;
  title: string;
  /** null: deleted on this device. */
  local: Record<string, unknown> | null;
  /** null: deleted on the server. */
  remote: Record<string, unknown> | null;
  /** "Keep both" needs an entry that can be copied. */
  canKeepBoth: boolean;
}

interface ConflictRow {
  kind: RowKind;
  id: string;
  remote_json: string | null;
  remote_revision: number;
}

async function openWorkspace(): Promise<WorkspaceHandle | null> {
  const id = getCurrentWorkspaceId();
  return id ? openWorkspaceDB(id) : null;
}

const allRows = (ws: WorkspaceHandle) =>
  ws.db.select<ConflictRow[]>(
    `SELECT kind, id, remote_json, remote_revision FROM sync_conflicts ORDER BY detected_at`,
  );

/** The entries a row belongs to. */
async function entryIds(ws: WorkspaceHandle, row: ConflictRow): Promise<string[]> {
  if (row.kind === 'core') return [row.id];
  if (row.kind === 'tool') return [];
  const local =
    (await readRow(ws.db, row.kind, row.id)) ??
    (row.remote_json ? (JSON.parse(row.remote_json) as Record<string, unknown>) : null);
  if (!local) return [];
  const ids =
    row.kind === 'aspect'
      ? [local['entity_id']]
      : [local['from_entity_id'], local['to_entity_id']];
  return ids as string[];
}

/** Parts of a deleted entry are decided together with the entry. */
async function visible(ws: WorkspaceHandle, rows: ConflictRow[]): Promise<ConflictRow[]> {
  const entries = new Set(rows.filter((r) => r.kind === 'core').map((r) => r.id));
  const out: ConflictRow[] = [];
  for (const row of rows) {
    const part = row.kind !== 'core' && row.remote_json === null;
    if (part && (await entryIds(ws, row)).some((id) => entries.has(id))) continue;
    out.push(row);
  }
  return out;
}

export async function countConflicts(ws: WorkspaceHandle): Promise<number> {
  return (await visible(ws, await allRows(ws))).length;
}

export async function listConflicts(): Promise<Conflict[]> {
  const ws = await openWorkspace();
  if (!ws) return [];
  const out: Conflict[] = [];
  for (const row of await visible(ws, await allRows(ws))) {
    const local = await readRow(ws.db, row.kind, row.id);
    const [entryId] = await entryIds(ws, row);
    const entry = entryId ? await readRow(ws.db, 'core', entryId) : null;
    out.push({
      kind: row.kind,
      id: row.id,
      title:
        (row.kind === 'tool' ? (local?.['name'] as string) : (entry?.['title'] as string)) ||
        t('Untitled'),
      local: local ? fromLocal(row.kind, local) : null,
      remote: row.remote_json ? (JSON.parse(row.remote_json) as Record<string, unknown>) : null,
      canKeepBoth: row.kind !== 'relation' && !!entry && !!local,
    });
  }
  return out;
}

const forget = (row: ConflictRow): Statement => ({
  sql: `DELETE FROM sync_conflicts WHERE kind = ? AND id = ?`,
  params: [row.kind, row.id],
});

/** Undo the soft delete of the aspects that went together with their entry. */
const restoreAspects = (entryId: string, deletedAt: string): Statement => ({
  sql: `UPDATE entity_aspects SET deleted_at = NULL, dirty = 1, edit_seq = edit_seq + 1
         WHERE entity_id = ? AND deleted_at = ?`,
  params: [entryId, deletedAt],
});

async function resolveOne(
  ws: WorkspaceHandle,
  row: ConflictRow,
  choice: 'mine' | 'theirs',
): Promise<Statement[]> {
  const table = TABLES[row.kind];
  const local = await readRow(ws.db, row.kind, row.id);
  const remote = row.remote_json ? (JSON.parse(row.remote_json) as RemoteRow) : null;
  const localDeletedAt = local?.['deleted_at'] as string | null | undefined;
  const remoteDeletedAt = (remote as { deleted_at?: string | null } | null)?.deleted_at;
  const statements: Statement[] = [forget(row)];

  if (choice === 'mine') {
    // "I have seen the server's version and want mine anyway."
    statements.push(
      local
        ? {
            sql: `UPDATE ${table} SET revision = ?, dirty = 1, edit_seq = edit_seq + 1 WHERE id = ?`,
            params: [row.remote_revision, row.id],
          }
        : {
            sql: `UPDATE sync_tombstones SET base_revision = ?, dirty = 1 WHERE kind = ? AND id = ?`,
            params: [row.remote_revision, row.kind, row.id],
          },
    );
    if (row.kind === 'core' && remoteDeletedAt && local && !localDeletedAt) {
      statements.push(restoreAspects(row.id, remoteDeletedAt));
    }
    return statements;
  }

  statements.push({
    sql: `DELETE FROM sync_tombstones WHERE kind = ? AND id = ?`,
    params: [row.kind, row.id],
  });
  if (remote) {
    statements.push(upsert(row.kind, { ...remote, revision: row.remote_revision }, false));
    if (row.kind === 'core' && localDeletedAt && !remoteDeletedAt) {
      statements.push(restoreAspects(row.id, localDeletedAt));
    }
  } else {
    statements.push(
      { sql: `DELETE FROM ${table} WHERE id = ?`, params: [row.id] },
      {
        sql: `INSERT INTO sync_tombstones (kind, id, revision, dirty, base_revision, deleted_at)
              VALUES (?, ?, ?, 0, ?, ?)`,
        params: [
          row.kind,
          row.id,
          row.remote_revision,
          row.remote_revision,
          new Date().toISOString(),
        ],
      },
    );
  }
  return statements;
}

/** A new entry with the content this device has now. */
async function copyEntry(
  ws: WorkspaceHandle,
  entryId: string,
  alsoDeletedAt: string | null,
): Promise<Statement[]> {
  const entry = await readRow(ws.db, 'core', entryId);
  if (!entry) return [];
  const aspects = await ws.db.select<Record<string, unknown>[]>(
    `SELECT * FROM entity_aspects WHERE entity_id = ? AND (deleted_at IS NULL OR deleted_at = ?)`,
    [entryId, alsoDeletedAt],
  );
  const now = new Date().toISOString();
  const copyId = crypto.randomUUID();

  const insert = (table: string, row: Record<string, unknown>): Statement => ({
    sql: `INSERT INTO ${table} (${Object.keys(row).join(', ')})
          VALUES (${Object.keys(row).map(() => '?').join(', ')})`,
    params: Object.values(row),
  });
  const fresh = {
    created_at: now,
    updated_at: now,
    deleted_at: null,
    revision: 0,
    dirty: 1,
    edit_seq: 0,
  };
  // A drawing is shown by its canvas, so the copy needs a canvas of its own.
  const canvases: Statement[] = [];
  const canvasIds = new Map<unknown, string>();
  for (const a of aspects) {
    if (a['aspect_type'] !== 'canvas_document') continue;
    const tool = await readRow(ws.db, 'tool', a['tool_instance_id'] as string);
    if (!tool) continue;
    const id = crypto.randomUUID();
    canvasIds.set(a['tool_instance_id'], id);
    canvases.push(
      insert(TABLES.tool, {
        ...tool,
        id,
        name: `${tool['name'] as string} (copy)`,
        created_at: now,
        updated_at: now,
        deleted_at: null,
        revision: 0,
        dirty: 1,
        edit_seq: 0,
        base_json: null,
      }),
    );
  }
  return [
    ...canvases,
    insert(TABLES.core, {
      ...entry,
      ...fresh,
      id: copyId,
      title: `${(entry['title'] as string) || 'Untitled'} (copy)`,
    }),
    ...aspects.map((a) =>
      insert(TABLES.aspect, {
        ...a,
        ...fresh,
        id: crypto.randomUUID(),
        entity_id: copyId,
        tool_instance_id: canvasIds.get(a['tool_instance_id']) ?? a['tool_instance_id'],
      }),
    ),
  ];
}

export async function resolveConflict(kind: RowKind, id: string, choice: Choice): Promise<void> {
  const ws = await openWorkspace();
  if (!ws) return;
  const rows = await allRows(ws);
  const row = rows.find((r) => r.kind === kind && r.id === id);
  if (!row) return;

  const statements: Statement[] = [];
  const [entryId] = await entryIds(ws, row);
  const local = await readRow(ws.db, kind, id);
  const remote = row.remote_json
    ? (JSON.parse(row.remote_json) as { deleted_at?: string | null })
    : null;
  if (choice === 'both' && entryId) {
    statements.push(...(await copyEntry(ws, entryId, remote?.deleted_at ?? null)));
  }
  const side = choice === 'mine' ? 'mine' : 'theirs';
  statements.push(...(await resolveOne(ws, row, side)));

  // A deletion covers the whole entry, so its parts follow the same choice.
  if (kind === 'core' && (!remote || remote.deleted_at || local?.['deleted_at'])) {
    for (const part of rows) {
      if (part.kind === 'core' || !(await entryIds(ws, part)).includes(id)) continue;
      statements.push(...(await resolveOne(ws, part, side)));
    }
  }

  await ws.batch(statements);
  const newCanvases = choice === 'both' && local?.['aspect_type'] === 'canvas_document';
  eventBus.emit('sync:applied', {
    coreIds: entryId ? [entryId] : [],
    aspectTypes: kind === 'aspect' ? [local?.['aspect_type'] as AspectType] : [],
    relationIds: kind === 'relation' ? [id] : [],
    toolIds: kind === 'tool' || newCanvases ? [id] : [],
  });
  eventBus.emit('sync:dirty', undefined);
}
