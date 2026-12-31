/** Upload of local changes. */
import type { SyncPushInput, SyncPushResult } from '@syncrohws/shared-types';
import { SYNC } from '../config';
import type { Statement } from '../db';
import { eventBus } from '../events';
import { cursorStatement, readMeta, type SyncContext } from './context';
import { trpcMutation } from './http';
import { fromLocal, TABLES, type LocalRow, type RowKind } from './rows';

/** Set by "Upload everything again": deleted rows are brought back. */
export const RESTORE_KEY = 'restore';

const LIMIT = SYNC.pushBatchLimit;

/** No open conflict and not refused in this version. */
const sendable = (kind: RowKind) => `dirty = 1
  AND NOT EXISTS (SELECT 1 FROM sync_conflicts c WHERE c.kind = '${kind}' AND c.id = t.id)
  AND NOT EXISTS (SELECT 1 FROM sync_rejected r
                   WHERE r.kind = '${kind}' AND r.id = t.id AND r.edit_seq = t.edit_seq)`;

const CONFLICTED_ENTRY = `SELECT id FROM sync_conflicts WHERE kind = 'core'`;

/** Rows that are about to be deleted are not uploaded first. */
const notBeingDeleted = (kind: RowKind) =>
  `NOT EXISTS (SELECT 1 FROM sync_tombstones d WHERE d.kind = '${kind}' AND d.id = t.id AND d.dirty = 1)`;

const FILTERS: Record<RowKind, string> = {
  core: `${sendable('core')} AND ${notBeingDeleted('core')}`,
  aspect: `${sendable('aspect')} AND ${notBeingDeleted('aspect')}
    AND entity_id NOT IN (${CONFLICTED_ENTRY})`,
  relation: `${sendable('relation')}
    AND from_entity_id NOT IN (${CONFLICTED_ENTRY}) AND to_entity_id NOT IN (${CONFLICTED_ENTRY})`,
  tool: sendable('tool'),
};

interface TombRow {
  kind: RowKind;
  id: string;
  base_revision: number;
}

async function collect(ctx: SyncContext) {
  const select = (kind: RowKind) =>
    ctx.db.select<LocalRow[]>(
      `SELECT * FROM ${TABLES[kind]} t WHERE ${FILTERS[kind]} LIMIT ${LIMIT}`,
    );
  const rows = {
    core: await select('core'),
    aspect: await select('aspect'),
    relation: await select('relation'),
    // An older server would ignore them without saying so.
    tool:
      Number((await readMeta(ctx, `protocol:${ctx.serverUrl}`)) ?? 0) >= 3
        ? await select('tool')
        : [],
  };
  const deletes = await ctx.db.select<TombRow[]>(
    `SELECT kind, id, base_revision FROM sync_tombstones t
      WHERE dirty = 1
        AND NOT EXISTS (SELECT 1 FROM sync_conflicts c WHERE c.kind = t.kind AND c.id = t.id)
        AND NOT EXISTS (SELECT 1 FROM sync_rejected r WHERE r.kind = 'delete' AND r.id = t.id)
      LIMIT ${LIMIT}`,
  );
  const wire = (kind: RowKind) =>
    rows[kind].map((row) => {
      const { revision, deleted_at, ...rest } = fromLocal(kind, row);
      return {
        ...rest,
        ...(kind === 'relation' ? {} : { deleted_at }),
        ...(kind === 'core' ? { description_json: row['description_json'] ?? undefined } : {}),
        base_revision: revision,
      };
    });

  /** `kind:id` → edit_seq of the version that is being sent. */
  const sent = new Map<string, number>();
  for (const kind of ['core', 'aspect', 'relation', 'tool'] as const) {
    for (const row of rows[kind]) sent.set(`${kind}:${row.id}`, row.edit_seq);
  }

  return {
    sent,
    size:
      rows.core.length +
      rows.aspect.length +
      rows.relation.length +
      rows.tool.length +
      deletes.length,
    body: {
      cores: wire('core'),
      aspects: wire('aspect'),
      relations: wire('relation'),
      tools: wire('tool'),
      deletes: deletes.map(({ kind, id, base_revision }) => ({ kind, id, base_revision })),
    } as unknown as Omit<SyncPushInput, 'workspace_id'>,
  };
}

/** Record the server's answer. Returns true if a conflict needs another pull. */
async function applyResult(
  ctx: SyncContext,
  result: SyncPushResult,
  sent: Map<string, number>,
  tools: SyncPushInput['tools'],
): Promise<boolean> {
  const statements: Statement[] = [];
  for (const ack of result.accepted) {
    if (ack.kind === 'delete') {
      statements.push({
        sql: `UPDATE sync_tombstones SET revision = ?, dirty = 0 WHERE id = ?`,
        params: [ack.revision, ack.id],
      });
      // A soft-deleted copy of the row must not be uploaded again.
      for (const table of Object.values(TABLES)) {
        statements.push({ sql: `UPDATE ${table} SET dirty = 0 WHERE id = ?`, params: [ack.id] });
      }
    } else {
      // Stays dirty if it was edited while the request was running.
      statements.push({
        sql: `UPDATE ${TABLES[ack.kind]} SET revision = ?,
                dirty = CASE WHEN edit_seq = ? THEN 0 ELSE 1 END WHERE id = ?`,
        params: [ack.revision, sent.get(`${ack.kind}:${ack.id}`) ?? -1, ack.id],
      });
      const tool = ack.kind === 'tool' ? tools.find((t) => t.id === ack.id) : undefined;
      if (tool) {
        // What the server has now: the base of the next merge.
        const { base_revision: _base, ...row } = tool;
        statements.push({
          sql: `UPDATE workspace_tools SET base_json = ? WHERE id = ?`,
          params: [JSON.stringify({ ...row, revision: ack.revision }), ack.id],
        });
      }
    }
    statements.push({ sql: `DELETE FROM sync_rejected WHERE id = ?`, params: [ack.id] });
  }

  for (const row of result.rejected ?? []) {
    statements.push({
      sql: `INSERT OR REPLACE INTO sync_rejected (kind, id, reason, edit_seq) VALUES (?, ?, ?, ?)`,
      params: [
        row.kind,
        row.id,
        row.reason ?? 'Not allowed for this account or workspace.',
        sent.get(`${row.kind}:${row.id}`) ?? 0,
      ],
    });
  }

  let needsPull = false;
  for (const c of result.conflicts) {
    if (c.deleted && c.kind !== 'delete') {
      // The download will not mention a deletion that is already behind us.
      const table = TABLES[c.kind];
      if (c.kind !== 'relation') {
        // Removed here as well: nothing to decide.
        statements.push({
          sql: `UPDATE ${table} SET dirty = 0 WHERE id = ? AND deleted_at IS NOT NULL`,
          params: [c.id],
        });
      }
      statements.push({
        sql: `INSERT OR REPLACE INTO sync_conflicts (kind, id, remote_json, remote_revision, detected_at)
              SELECT ?, ?, NULL, ?, ? FROM ${table} WHERE id = ? AND dirty = 1`,
        params: [c.kind, c.id, c.server_revision, new Date().toISOString(), c.id],
      });
      eventBus.emit('sync:conflict', c);
    } else {
      needsPull = true;
    }
  }

  // Written even after a cancel: `ctx` still points at the right workspace, and
  // dropping the answer would turn our own upload into a conflict later.
  await ctx.batch(statements);
  return needsPull;
}

export async function push(ctx: SyncContext): Promise<{ pushed: number; needsPull: boolean }> {
  const restore = (await readMeta(ctx, RESTORE_KEY)) !== null;
  let pushed = 0;
  let needsPull = false;

  for (;;) {
    ctx.signal.throwIfAborted();
    const batch = await collect(ctx);
    if (batch.size === 0) break;

    const result = await trpcMutation<SyncPushResult>(ctx.serverUrl, ctx.token, 'sync.push', {
      workspace_id: ctx.workspaceId,
      ...batch.body,
      ...(restore ? { restore: true } : {}),
    });
    if (await applyResult(ctx, result, batch.sent, batch.body.tools)) needsPull = true;
    pushed += result.accepted.length;
    // Nothing moved: looping again would only send the same rows.
    if (result.accepted.length === 0 && !result.rejected?.length) break;
    // Rows edited during every round would keep the loop going for ever.
    if (pushed > 100_000) break;
  }

  if (restore) {
    await ctx.batch([{ sql: `DELETE FROM sync_meta WHERE key = ?`, params: [RESTORE_KEY] }]);
  }
  if (pushed > 0) {
    await ctx.batch([
      cursorStatement(ctx.serverUrl, { last_pushed_at: new Date().toISOString() }),
    ]);
  }
  return { pushed, needsPull };
}
