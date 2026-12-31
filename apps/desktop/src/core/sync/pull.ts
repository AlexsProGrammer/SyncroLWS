/**
 * Download. Each page is written together with the new position in one
 * transaction, so a cancelled cycle continues where it stopped.
 *
 * A row with unsent changes is never overwritten: if the server has a newer,
 * different version, it is kept in `sync_conflicts` until the user decides.
 */
import { t } from '@/i18n';
import type { SyncAspect, SyncPullResult, SyncTool, Tombstone, TombstoneKind } from '@syncrohws/shared-types';
import type { Statement } from '../db';
import { eventBus } from '../events';
import { useSyncStore } from '../../store/syncStore';
import { cursorStatement, readCursor, readMeta, writeMeta, type SyncContext } from './context';
import { trpcQuery } from './http';
import {
  mergeTool,
  readRow,
  sameContent,
  TABLES,
  upsert,
  type LocalRow,
  type RemoteRow,
  type RowKind,
} from './rows';

const PAGE_SIZE = 500;

/** Matches a child row whose entry has unsent changes. */
const PARENT_EDITED: Record<RowKind, string> = {
  core: '0',
  aspect: `EXISTS (SELECT 1 FROM base_entities p WHERE p.id = entity_aspects.entity_id AND p.dirty = 1)`,
  relation: `EXISTS (SELECT 1 FROM base_entities p WHERE p.dirty = 1
               AND p.id IN (entity_relations.from_entity_id, entity_relations.to_entity_id))`,
  tool: '0',
};

interface Changes {
  coreIds: Set<string>;
  aspectTypes: Set<SyncAspect['aspect_type']>;
  relationIds: Set<string>;
  toolIds: Set<string>;
  /** Names of what clients handed in through the portal. */
  portal: string[];
  /** Ids of this page that may have become conflicts. */
  touched: { kind: RowKind; id: string }[];
}

async function addRow(
  ctx: SyncContext,
  kind: RowKind,
  remote: RemoteRow,
  statements: Statement[],
  changes: Changes,
): Promise<void> {
  const table = TABLES[kind];
  const key = [kind, remote.id];
  let local = await readRow(ctx.db, kind, remote.id);
  let statementsBefore: Statement[] = [];

  if (!local && kind === 'aspect') {
    // Two devices added the same aspect while offline, each with its own id.
    const a = remote as SyncAspect;
    const [twin] = await ctx.db.select<{ id: string }[]>(
      `SELECT id FROM entity_aspects WHERE entity_id = ? AND aspect_type = ?
         AND IFNULL(tool_instance_id, '') = ?`,
      [a.entity_id, a.aspect_type, a.tool_instance_id ?? ''],
    );
    const row = twin ? await readRow(ctx.db, kind, twin.id) : null;
    if (row && row.revision === 0) {
      // Never uploaded: continue under the server's id and compare as usual.
      statementsBefore = [
        { sql: `UPDATE entity_aspects SET id = ? WHERE id = ?`, params: [a.id, row.id] },
      ];
      local = row;
    } else if (row && !row.dirty) {
      statementsBefore = [{ sql: `DELETE FROM entity_aspects WHERE id = ?`, params: [row.id] }];
    }
  }
  statements.push(...statementsBefore);

  const newer = !local || remote.revision > local.revision;
  if (kind === 'tool' && local?.dirty === 1 && newer && local['base_json']) {
    const merge = mergeStatement(local, remote as SyncTool);
    if (merge) {
      statements.push(merge);
      changes.toolIds.add(remote.id);
    }
  }
  const equal = !!local && local.dirty === 1 && newer && sameContent(kind, local, remote);
  if (equal) {
    statements.push({
      sql: `UPDATE ${table} SET revision = ?, dirty = 0 WHERE id = ? AND edit_seq = ?`,
      params: [remote.revision, remote.id, local!.edit_seq],
    });
  }

  statements.push(upsert(kind, remote, true));

  // Whatever is still dirty and older than the server now is a conflict.
  const conflict = [...key, JSON.stringify(remote), remote.revision, new Date().toISOString()];
  statements.push(
    {
      sql: `INSERT OR REPLACE INTO sync_conflicts (kind, id, remote_json, remote_revision, detected_at)
            SELECT ?, ?, ?, ?, ? FROM ${table} WHERE id = ? AND dirty = 1 AND revision < ?`,
      params: [...conflict, remote.id, remote.revision],
    },
    {
      sql: `INSERT OR REPLACE INTO sync_conflicts (kind, id, remote_json, remote_revision, detected_at)
            SELECT ?, ?, ?, ?, ? FROM sync_tombstones
             WHERE kind = ? AND id = ? AND dirty = 1 AND base_revision < ?`,
      params: [...conflict, ...key, remote.revision],
    },
    {
      sql: `DELETE FROM sync_conflicts WHERE kind = ? AND id = ?
              AND NOT EXISTS (SELECT 1 FROM ${table} WHERE id = ? AND dirty = 1)
              AND NOT EXISTS (SELECT 1 FROM sync_tombstones WHERE kind = ? AND id = ? AND dirty = 1)`,
      params: [...key, remote.id, ...key],
    },
  );
  changes.touched.push({ kind, id: remote.id });

  // A client handed something in through the portal: tell the owner.
  if (!local && kind === 'aspect') {
    const { source, name } = (remote as SyncAspect).data as { source?: string; name?: string };
    if (source === 'portal-upload' || source === 'portal-submit') {
      changes.portal.push(name ?? 'A new note');
    }
  }

  // Our own rows come back after a push; they change nothing on screen.
  if (!newer || equal || local?.dirty) return;
  if (kind === 'core') changes.coreIds.add(remote.id);
  else if (kind === 'aspect') changes.aspectTypes.add((remote as SyncAspect).aspect_type);
  else if (kind === 'tool') changes.toolIds.add(remote.id);
  else changes.relationIds.add(remote.id);
}

/** Both sides changed a tool instance: write the combination, if there is one. */
function mergeStatement(local: LocalRow, remote: SyncTool): Statement | null {
  const merged = mergeTool(JSON.parse(local['base_json'] as string) as SyncTool, local, remote);
  if (!merged) return null;
  return {
    sql: `UPDATE workspace_tools
             SET name = ?, description = ?, config = ?, sort_order = ?, deleted_at = ?,
                 revision = ?, base_json = ?, dirty = ?
           WHERE id = ? AND edit_seq = ?`,
    params: [
      merged.name,
      merged.description,
      JSON.stringify(merged.config),
      merged.sort_order,
      merged.deleted_at,
      remote.revision,
      JSON.stringify(remote),
      sameContent('tool', { ...local, ...merged, config: JSON.stringify(merged.config) }, remote)
        ? 0
        : 1,
      remote.id,
      local.edit_seq,
    ],
  };
}

async function addTombstone(
  ctx: SyncContext,
  t: Tombstone & { kind: TombstoneKind },
  statements: Statement[],
  changes: Changes,
): Promise<void> {
  const table = TABLES[t.kind];
  // Removed here as well: nothing to decide. (Relations have no soft delete.)
  const keep = t.kind === 'relation' ? 'dirty = 1' : '(dirty = 1 AND deleted_at IS NULL)';
  const local = await readRow(ctx.db, t.kind, t.id);
  const now = new Date().toISOString();

  statements.push(
    {
      sql: `DELETE FROM ${table} WHERE id = ? AND NOT ${keep} AND revision <= ?
              AND NOT ${PARENT_EDITED[t.kind]}`,
      params: [t.id, t.revision],
    },
    // Still there: edited here, or part of an entry that was.
    {
      sql: `INSERT OR REPLACE INTO sync_conflicts (kind, id, remote_json, remote_revision, detected_at)
            SELECT ?, ?, NULL, ?, ? FROM ${table} WHERE id = ? AND revision < ?`,
      params: [t.kind, t.id, t.revision, now, t.id, t.revision],
    },
    {
      sql: `INSERT INTO sync_tombstones (kind, id, revision, dirty, base_revision, deleted_at)
            VALUES (?, ?, ?, 0, ?, ?)
            ON CONFLICT(kind, id) DO UPDATE SET
              revision = excluded.revision, dirty = 0, deleted_at = excluded.deleted_at`,
      params: [t.kind, t.id, t.revision, t.revision, now],
    },
  );
  changes.touched.push({ kind: t.kind, id: t.id });

  if (!local || local.dirty) return;
  if (t.kind === 'core') changes.coreIds.add(t.id);
  else if (t.kind === 'aspect') {
    changes.aspectTypes.add(local['aspect_type'] as SyncAspect['aspect_type']);
  } else changes.relationIds.add(t.id);
}

async function writePage(ctx: SyncContext, page: SyncPullResult, cursor: number): Promise<void> {
  const changes: Changes = {
    coreIds: new Set(),
    aspectTypes: new Set(),
    relationIds: new Set(),
    toolIds: new Set(),
    portal: [],
    touched: [],
  };
  const statements: Statement[] = [];
  for (const row of page.cores) await addRow(ctx, 'core', row, statements, changes);
  for (const row of page.aspects) await addRow(ctx, 'aspect', row, statements, changes);
  for (const row of page.relations) await addRow(ctx, 'relation', row, statements, changes);
  for (const row of page.tools ?? []) await addRow(ctx, 'tool', row, statements, changes);
  for (const row of page.tombstones) await addTombstone(ctx, row, statements, changes);
  statements.push(
    cursorStatement(ctx.serverUrl, {
      last_pull_revision: cursor,
      last_pulled_at: new Date().toISOString(),
    }),
  );

  ctx.signal.throwIfAborted();
  await ctx.batch(statements);

  if (changes.portal.length > 0) {
    eventBus.emit('notification:show', {
      title: t('Received through the portal'),
      body: changes.portal.slice(0, 5).join(', '),
      type: 'info',
    });
  }

  for (const { kind, id } of changes.touched) {
    const [row] = await ctx.db.select<{ remote_revision: number }[]>(
      `SELECT remote_revision FROM sync_conflicts WHERE kind = ? AND id = ?`,
      [kind, id],
    );
    if (row) eventBus.emit('sync:conflict', { kind, id, server_revision: row.remote_revision });
  }
  const { coreIds, aspectTypes, relationIds, toolIds } = changes;
  if (ctx.isOpen() && coreIds.size + aspectTypes.size + relationIds.size + toolIds.size > 0) {
    eventBus.emit('sync:applied', {
      coreIds: [...coreIds],
      aspectTypes: [...aspectTypes],
      relationIds: [...relationIds],
      toolIds: [...toolIds],
    });
  }
}

export async function pull(ctx: SyncContext): Promise<void> {
  // Servers before protocol 2 could skip rows. Download everything once from a
  // fixed server; unsent changes are safe, see above.
  const fullPullKey = `full_pull:${ctx.serverUrl}`;
  let fullPullDone = (await readMeta(ctx, fullPullKey)) !== null;
  // Servers from protocol 3 on send tool instances. Download once more for
  // those that lie behind the position.
  const toolPullKey = `full_pull_tools:${ctx.serverUrl}`;
  let toolPullDone = (await readMeta(ctx, toolPullKey)) !== null;
  let cursor = await readCursor(ctx, ctx.serverUrl);
  let received = 0;

  for (;;) {
    const page = await trpcQuery<SyncPullResult>(
      ctx.serverUrl,
      ctx.token,
      'sync.pull',
      { workspace_id: ctx.workspaceId, since_revision: cursor, limit: PAGE_SIZE },
      ctx.signal,
    );
    ctx.signal.throwIfAborted();

    const protocol = page.protocol ?? 1;
    await ctx.batch([writeMeta(`protocol:${ctx.serverUrl}`, String(protocol))]);
    const needsFull = !fullPullDone && protocol >= 2;
    const needsTools = !toolPullDone && protocol >= 3;
    if (needsFull || needsTools) {
      const restart = cursor > 0;
      if (restart) cursor = 0;
      const now = new Date().toISOString();
      const markers = [
        ...(needsFull ? [writeMeta(fullPullKey, now)] : []),
        ...(needsTools ? [writeMeta(toolPullKey, now)] : []),
      ];
      fullPullDone ||= needsFull;
      toolPullDone ||= needsTools;
      await ctx.batch([
        ...markers,
        ...(restart ? [cursorStatement(ctx.serverUrl, { last_pull_revision: 0 })] : []),
      ]);
      if (restart) continue;
    }

    const next = Math.max(cursor, page.latest_revision);
    await writePage(ctx, page, next);
    received +=
      page.cores.length +
      page.aspects.length +
      page.relations.length +
      (page.tools?.length ?? 0) +
      page.tombstones.length;

    // Without progress the same page would come again and again.
    if (!page.has_more || next === cursor) break;
    cursor = next;
    useSyncStore.getState().setStatus({ downloaded: received });
  }
}
