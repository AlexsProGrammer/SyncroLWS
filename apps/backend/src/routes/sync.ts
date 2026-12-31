import { TRPCError } from '@trpc/server';
import { eq, and, gt, inArray, or, sql, getTableColumns, type SQL } from 'drizzle-orm';
import { db } from '../db/client';
import {
  baseEntities,
  entityAspects,
  entityRelations,
  tombstones,
  profileWorkspaces,
  profiles,
  workspaceTools,
} from '../db/schema';
import {
  PushAspectInputSchema,
  PushCoreInputSchema,
  PushDeleteInputSchema,
  PushRelationInputSchema,
  PushToolInputSchema,
  WorkspaceListInputSchema,
  SYNC_PROTOCOL,
  SyncPullInputSchema,
  SyncPushEnvelopeSchema,
} from '@syncrohws/shared-types';
import type { z } from 'zod';
import { lockWorkspace, notifyWorkspace } from '../sync-notify';
import { t, protectedProcedure } from '../trpc';
import { record } from '../audit';
import {
  assertWorkspaceAccess,
  inScope,
  requireSyncScope,
  scopeFilter,
  type SyncScope,
} from '../access';

// ── helpers ───────────────────────────────────────────────────────────────────

const NEXT_REV = sql<number>`nextval('sync_revision')`;

/**
 * `profile_id` of rows written with a user token. In team mode the workspace
 * membership is the gate, so the column only needs a stable value.
 */
const ENTERPRISE_PROFILE_TAG = 'enterprise';

// ── sync.pull ─────────────────────────────────────────────────────────────────

const pullProcedure = protectedProcedure
  .input(SyncPullInputSchema)
  .query(async ({ input, ctx }) => {
    const scope = requireSyncScope(ctx.auth);
    const since = input.since_revision;
    const limit = input.limit;

    await assertWorkspaceAccess(ctx.auth, scope, input.workspace_id, 'read');

    // One snapshot for all four tables, or a push that commits in between
    // could show its later rows while its earlier ones are missing.
    const { cores, aspects, relations, tools, tombs } = await db.transaction(
      async (tx) => {
        const cores = await tx
          .select()
          .from(baseEntities)
          .where(
            and(
              scopeFilter(scope, baseEntities, input.workspace_id),
              gt(baseEntities.revision, since),
            ),
          )
          .orderBy(baseEntities.revision)
          .limit(limit);

        const aspects = await tx
          .select()
          .from(entityAspects)
          .where(
            and(
              scopeFilter(scope, entityAspects, input.workspace_id),
              gt(entityAspects.revision, since),
            ),
          )
          .orderBy(entityAspects.revision)
          .limit(limit);

        const relations = await tx
          .select()
          .from(entityRelations)
          .where(
            and(
              scopeFilter(scope, entityRelations, input.workspace_id),
              gt(entityRelations.revision, since),
            ),
          )
          .orderBy(entityRelations.revision)
          .limit(limit);

        const tools = await tx
          .select()
          .from(workspaceTools)
          .where(
            and(
              scopeFilter(scope, workspaceTools, input.workspace_id),
              gt(workspaceTools.revision, since),
            ),
          )
          .orderBy(workspaceTools.revision)
          .limit(limit);

        const tombs = await tx
          .select()
          .from(tombstones)
          .where(
            and(
              scopeFilter(scope, tombstones, input.workspace_id),
              gt(tombstones.revision, since),
            ),
          )
          .orderBy(tombstones.revision)
          .limit(limit);

        return { cores, aspects, relations, tools, tombs };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );

    // A table that returned `limit` rows may hold more, so the next pull must
    // not start above its last row. Rows of the other tables are sent twice.
    const tables = [cores, aspects, relations, tools, tombs];
    const lastRevision = (rows: { revision: number }[]) => rows[rows.length - 1]!.revision;
    const cutOff = tables.filter((rows) => rows.length === limit);
    const has_more = cutOff.length > 0;
    const latest = has_more
      ? Math.min(...cutOff.map(lastRevision))
      : Math.max(since, ...tables.filter((rows) => rows.length > 0).map(lastRevision));

    return {
      cores: cores.map((r) => ({
        id: r.id,
        title: r.title,
        description: r.description,
        description_json: r.description_json ?? undefined,
        color: r.color,
        icon: r.icon,
        tags: (r.tags as string[]) ?? [],
        parent_id: r.parent_id,
        created_at: r.created_at.toISOString(),
        updated_at: r.updated_at.toISOString(),
        deleted_at: r.deleted_at ? r.deleted_at.toISOString() : null,
        revision: r.revision,
      })),
      aspects: aspects.map((r) => ({
        id: r.id,
        entity_id: r.entity_id,
        aspect_type: r.aspect_type as never,
        data: (r.data as Record<string, unknown>) ?? {},
        tool_instance_id: r.tool_instance_id,
        sort_order: r.sort_order,
        created_at: r.created_at.toISOString(),
        updated_at: r.updated_at.toISOString(),
        deleted_at: r.deleted_at ? r.deleted_at.toISOString() : null,
        revision: r.revision,
      })),
      relations: relations.map((r) => ({
        id: r.id,
        from_entity_id: r.from_entity_id,
        to_entity_id: r.to_entity_id,
        kind: r.kind as never,
        metadata: (r.metadata as Record<string, unknown>) ?? {},
        created_at: r.created_at.toISOString(),
        revision: r.revision,
      })),
      tools: tools.map((r) => ({
        id: r.id,
        tool_id: r.tool_id,
        name: r.name,
        description: r.description,
        config: (r.config as Record<string, unknown>) ?? {},
        sort_order: r.sort_order,
        created_at: r.created_at.toISOString(),
        updated_at: r.updated_at.toISOString(),
        deleted_at: r.deleted_at ? r.deleted_at.toISOString() : null,
        revision: r.revision,
      })),
      tombstones: tombs.map((r) => ({
        kind: r.kind as 'core' | 'aspect' | 'relation',
        id: r.id,
        revision: r.revision,
      })),
      latest_revision: latest,
      has_more,
      protocol: SYNC_PROTOCOL,
    };
  });

// ── sync.push ─────────────────────────────────────────────────────────────────

type RowKind = 'core' | 'aspect' | 'relation' | 'tool';
/** Tool instances are only soft-deleted, so they have no tombstones. */
type DeletableKind = Exclude<RowKind, 'tool'>;
type AckKind = RowKind | 'delete';
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const TABLES = {
  core: baseEntities,
  aspect: entityAspects,
  relation: entityRelations,
  tool: workspaceTools,
} as const;

type CoreInput = z.infer<typeof PushCoreInputSchema>;
type AspectInput = z.infer<typeof PushAspectInputSchema>;
type RelationInput = z.infer<typeof PushRelationInputSchema>;
type ToolInput = z.infer<typeof PushToolInputSchema>;
type DeleteInput = z.infer<typeof PushDeleteInputSchema>;

export interface Ack {
  kind: AckKind;
  id: string;
  revision: number;
}
export interface Conflict {
  kind: AckKind;
  id: string;
  server_revision: number;
  deleted?: boolean;
}
export interface Rejection {
  kind: AckKind;
  id: string;
  reason: string;
}

/** Deliberately vague: it must not reveal whether an id exists. */
const NOT_ALLOWED = 'Not allowed for this account or workspace.';
const INVALID = 'The server could not store this entry.';

/** Rows per statement, well below the parameter limit of Postgres. */
const CHUNK = 500;

function chunks<T>(rows: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += CHUNK) out.push(rows.slice(i, i + CHUNK));
  return out;
}

interface Batch {
  cores: CoreInput[];
  aspects: AspectInput[];
  relations: RelationInput[];
  tools: ToolInput[];
  deletes: DeleteInput[];
}

/** Check every row on its own, so that one bad row does not block the others. */
function parseBatch(
  input: z.infer<typeof SyncPushEnvelopeSchema>,
  rejected: Rejection[],
): Batch {
  function parse<S extends z.ZodTypeAny>(kind: AckKind, schema: S, rows: unknown[]): z.infer<S>[] {
    // Last one wins: one statement cannot write the same row twice.
    const byId = new Map<string, z.infer<S>>();
    for (const raw of rows) {
      const result = schema.safeParse(raw);
      if (result.success) {
        byId.set((result.data as { id: string }).id, result.data);
        continue;
      }
      const id = (raw as { id?: unknown } | null)?.id;
      const issue = result.error.issues[0];
      rejected.push({
        kind,
        id: typeof id === 'string' ? id : '',
        reason: `Invalid ${issue?.path.join('.') || 'entry'}: ${issue?.message ?? 'not accepted'}`,
      });
    }
    return [...byId.values()];
  }
  return {
    cores: parse('core', PushCoreInputSchema, input.cores),
    aspects: parse('aspect', PushAspectInputSchema, input.aspects),
    relations: parse('relation', PushRelationInputSchema, input.relations),
    tools: parse('tool', PushToolInputSchema, input.tools),
    deletes: parse('delete', PushDeleteInputSchema, input.deletes),
  };
}

interface Existing {
  workspace_id: string;
  profile_id: string;
  revision: number;
}

interface State {
  rows: Record<RowKind, Map<string, Existing>>;
  /** Keyed by `kind:id`. */
  tombs: Map<string, Existing>;
}

/** Everything the batch touches, looked up without any scope filter. */
async function loadState(tx: Tx, batch: Batch): Promise<State> {
  const ids: Record<RowKind, Set<string>> = {
    // Also the entries that aspects and relations point to.
    core: new Set([
      ...batch.cores.map((r) => r.id),
      ...batch.aspects.map((r) => r.entity_id),
      ...batch.relations.flatMap((r) => [r.from_entity_id, r.to_entity_id]),
    ]),
    aspect: new Set(batch.aspects.map((r) => r.id)),
    relation: new Set(batch.relations.map((r) => r.id)),
    tool: new Set(batch.tools.map((r) => r.id)),
  };
  for (const row of batch.deletes) ids[row.kind].add(row.id);

  const state: State = {
    rows: { core: new Map(), aspect: new Map(), relation: new Map(), tool: new Map() },
    tombs: new Map(),
  };
  for (const kind of ['core', 'aspect', 'relation', 'tool'] as const) {
    const table = TABLES[kind];
    for (const part of chunks([...ids[kind]])) {
      const found = await tx
        .select({
          id: table.id,
          workspace_id: table.workspace_id,
          profile_id: table.profile_id,
          revision: table.revision,
        })
        .from(table)
        .where(inArray(table.id, part));
      for (const row of found) state.rows[kind].set(row.id, row);
    }
  }
  const allIds = [...new Set([...ids.core, ...ids.aspect, ...ids.relation])];
  for (const part of chunks(allIds)) {
    const found = await tx.select().from(tombstones).where(inArray(tombstones.id, part));
    for (const row of found) state.tombs.set(`${row.kind}:${row.id}`, row);
  }
  return state;
}

/** Errors about the values of a row: SQLSTATE classes 22 (data) and 23 (constraint). */
function isRowError(err: unknown): boolean {
  for (let e = err as { code?: unknown; cause?: unknown } | undefined; e; e = e.cause as typeof e) {
    if (typeof e.code === 'string') return /^2[23]/.test(e.code);
  }
  return false;
}

/**
 * Write rows in one statement. If the database refuses one of them, write them
 * one by one in savepoints, so that only the bad ones are left out.
 */
async function writeRows<T>(
  tx: Tx,
  kind: AckKind,
  rows: T[],
  id: (row: T) => string,
  write: (tx: Tx, rows: T[]) => Promise<{ id: string; revision: number }[]>,
  accepted: Ack[],
  rejected: Rejection[],
): Promise<void> {
  for (const part of chunks(rows)) {
    let written: { id: string; revision: number }[] = [];
    const refused = new Set<string>();
    try {
      written = await tx.transaction((sp) => write(sp, part));
    } catch (err) {
      if (!isRowError(err)) throw err;
      for (const row of part) {
        try {
          written.push(...(await tx.transaction((sp) => write(sp, [row]))));
        } catch (rowErr) {
          if (!isRowError(rowErr)) throw rowErr;
          refused.add(id(row));
          rejected.push({ kind, id: id(row), reason: INVALID });
        }
      }
    }
    const done = new Map(written.map((w) => [w.id, w.revision]));
    for (const row of part) {
      const revision = done.get(id(row));
      if (revision !== undefined) accepted.push({ kind, id: id(row), revision });
      // The scope filter of the statement left it out.
      else if (!refused.has(id(row))) rejected.push({ kind, id: id(row), reason: NOT_ALLOWED });
    }
  }
}

/** `SET column = excluded.column` for an upsert of several rows. */
function fromExcluded(
  table: (typeof TABLES)[RowKind],
  columns: string[],
): Record<string, SQL> {
  const all = getTableColumns(table) as Record<string, { name: string }>;
  return Object.fromEntries(
    [...columns, 'revision'].map((c) => [c, sql.raw(`excluded."${all[c]!.name}"`)]),
  );
}

interface Writer {
  scope: SyncScope;
  workspaceId: string;
  profileId: string;
  deviceId: string | null;
}

/** Remove rows and leave tombstones, so that other devices forget them too. */
async function deleteRows(
  tx: Tx,
  writer: Writer,
  kind: DeletableKind,
  ids: string[],
): Promise<{ id: string; revision: number }[]> {
  if (ids.length === 0) return [];
  const table = TABLES[kind];
  await tx
    .delete(table)
    .where(and(inArray(table.id, ids), scopeFilter(writer.scope, table, writer.workspaceId)));
  return tx
    .insert(tombstones)
    .values(
      ids.map((id) => ({
        kind,
        id,
        profile_id: writer.profileId,
        workspace_id: writer.workspaceId,
        revision: NEXT_REV,
        deleted_at: new Date(),
        last_modified_by_device: writer.deviceId,
      })),
    )
    .onConflictDoUpdate({
      target: [tombstones.kind, tombstones.id],
      set: {
        revision: sql`excluded.revision`,
        deleted_at: sql`excluded.deleted_at`,
        last_modified_by_device: sql`excluded.last_modified_by_device`,
      },
      setWhere: scopeFilter(writer.scope, tombstones, writer.workspaceId),
    })
    .returning({ id: tombstones.id, revision: tombstones.revision });
}

/** Aspects and relations of deleted entries must not stay behind. */
async function deleteDependents(tx: Tx, writer: Writer, coreIds: string[]): Promise<void> {
  if (coreIds.length === 0) return;
  const aspects = await tx
    .select({ id: entityAspects.id })
    .from(entityAspects)
    .where(
      and(
        inArray(entityAspects.entity_id, coreIds),
        scopeFilter(writer.scope, entityAspects, writer.workspaceId),
      ),
    );
  const relations = await tx
    .select({ id: entityRelations.id })
    .from(entityRelations)
    .where(
      and(
        or(
          inArray(entityRelations.from_entity_id, coreIds),
          inArray(entityRelations.to_entity_id, coreIds),
        ),
        scopeFilter(writer.scope, entityRelations, writer.workspaceId),
      ),
    );
  await deleteRows(tx, writer, 'aspect', aspects.map((r) => r.id));
  await deleteRows(tx, writer, 'relation', relations.map((r) => r.id));
}

const pushProcedure = protectedProcedure
  .input(SyncPushEnvelopeSchema)
  .mutation(async ({ input, ctx }) => {
    const scope = requireSyncScope(ctx.auth);
    await assertWorkspaceAccess(ctx.auth, scope, input.workspace_id, 'write');

    const workspaceId = input.workspace_id;
    const writer: Writer = {
      scope,
      workspaceId,
      profileId: scope.mode === 'device' ? scope.profileId : ENTERPRISE_PROFILE_TAG,
      deviceId: scope.deviceId,
    };
    const { profileId, deviceId } = writer;

    // All writes run in one transaction, so a partial push is impossible.
    const { accepted, conflicts, rejected } = await db.transaction(async (tx) => {
      await lockWorkspace(tx, workspaceId);

      const accepted: Ack[] = [];
      const conflicts: Conflict[] = [];
      const rejected: Rejection[] = [];
      const batch = parseBatch(input, rejected);
      const state = await loadState(tx, batch);
      /** Deleted rows that this push brings back. */
      const revived: { kind: DeletableKind; id: string }[] = [];
      const revivedCores = new Set<string>();

      const foreign = (row: Existing | undefined) =>
        row !== undefined && !inScope(scope, row, workspaceId);
      const foreignEntity = (id: string) => foreign(state.rows.core.get(id));

      /** Permission and version checks. True if the row may be written. */
      function admit(
        kind: RowKind,
        row: { id: string; base_revision: number },
        references: string[],
      ): boolean {
        const existing = state.rows[kind].get(row.id);
        const tomb = state.tombs.get(`${kind}:${row.id}`);
        if (foreign(existing) || foreign(tomb) || references.some(foreignEntity)) {
          rejected.push({ kind, id: row.id, reason: NOT_ALLOWED });
          return false;
        }
        if (existing) {
          if (existing.revision <= row.base_revision) return true;
          conflicts.push({ kind, id: row.id, server_revision: existing.revision });
          return false;
        }
        // Unknown row: was it, or the entry it belongs to, deleted here?
        const deleted = [
          tomb,
          ...references
            .filter((id) => !state.rows.core.has(id) && !revivedCores.has(id))
            .map((id) => state.tombs.get(`core:${id}`)),
        ].find((t) => t !== undefined);
        // `base_revision` at or above the tombstone: the client has seen the
        // deletion and keeps its version on purpose.
        if (deleted && !input.restore && row.base_revision < deleted.revision) {
          conflicts.push({ kind, id: row.id, server_revision: deleted.revision, deleted: true });
          return false;
        }
        if (tomb && kind !== 'tool') revived.push({ kind, id: row.id });
        return true;
      }

      // Cores
      const cores = batch.cores.filter((row) => admit('core', row, []));
      for (const row of cores) revivedCores.add(row.id);
      await writeRows(
        tx,
        'core',
        cores,
        (row) => row.id,
        (sp, rows) =>
          sp
            .insert(baseEntities)
            .values(
              rows.map((row) => ({
                id: row.id,
                profile_id: profileId,
                workspace_id: workspaceId,
                title: row.title,
                description: row.description,
                description_json: row.description_json ?? null,
                color: row.color,
                icon: row.icon,
                tags: row.tags,
                parent_id: row.parent_id,
                created_at: new Date(row.created_at),
                updated_at: new Date(row.updated_at),
                deleted_at: row.deleted_at ? new Date(row.deleted_at) : null,
                revision: NEXT_REV,
                last_modified_by_device: deviceId,
              })),
            )
            .onConflictDoUpdate({
              target: baseEntities.id,
              set: fromExcluded(baseEntities, [
                'title',
                'description',
                'description_json',
                'color',
                'icon',
                'tags',
                'parent_id',
                'updated_at',
                'deleted_at',
                'last_modified_by_device',
              ]),
              setWhere: scopeFilter(scope, baseEntities, workspaceId),
            })
            .returning({ id: baseEntities.id, revision: baseEntities.revision }),
        accepted,
        rejected,
      );

      // Aspects
      await writeRows(
        tx,
        'aspect',
        batch.aspects.filter((row) => admit('aspect', row, [row.entity_id])),
        (row) => row.id,
        (sp, rows) =>
          sp
            .insert(entityAspects)
            .values(
              rows.map((row) => ({
                id: row.id,
                entity_id: row.entity_id,
                profile_id: profileId,
                workspace_id: workspaceId,
                aspect_type: row.aspect_type,
                data: row.data,
                tool_instance_id: row.tool_instance_id,
                sort_order: row.sort_order,
                created_at: new Date(row.created_at),
                updated_at: new Date(row.updated_at),
                deleted_at: row.deleted_at ? new Date(row.deleted_at) : null,
                revision: NEXT_REV,
                last_modified_by_device: deviceId,
              })),
            )
            .onConflictDoUpdate({
              target: entityAspects.id,
              set: fromExcluded(entityAspects, [
                'data',
                'tool_instance_id',
                'sort_order',
                'updated_at',
                'deleted_at',
                'last_modified_by_device',
              ]),
              setWhere: scopeFilter(scope, entityAspects, workspaceId),
            })
            .returning({ id: entityAspects.id, revision: entityAspects.revision }),
        accepted,
        rejected,
      );

      // Relations
      await writeRows(
        tx,
        'relation',
        batch.relations.filter((row) =>
          admit('relation', row, [row.from_entity_id, row.to_entity_id]),
        ),
        (row) => row.id,
        (sp, rows) =>
          sp
            .insert(entityRelations)
            .values(
              rows.map((row) => ({
                id: row.id,
                profile_id: profileId,
                workspace_id: workspaceId,
                from_entity_id: row.from_entity_id,
                to_entity_id: row.to_entity_id,
                kind: row.kind,
                metadata: row.metadata,
                created_at: new Date(row.created_at),
                revision: NEXT_REV,
                last_modified_by_device: deviceId,
              })),
            )
            .onConflictDoUpdate({
              target: entityRelations.id,
              set: fromExcluded(entityRelations, ['metadata', 'last_modified_by_device']),
              setWhere: scopeFilter(scope, entityRelations, workspaceId),
            })
            .returning({ id: entityRelations.id, revision: entityRelations.revision }),
        accepted,
        rejected,
      );

      // Tool instances
      await writeRows(
        tx,
        'tool',
        batch.tools.filter((row) => admit('tool', row, [])),
        (row) => row.id,
        (sp, rows) =>
          sp
            .insert(workspaceTools)
            .values(
              rows.map((row) => ({
                id: row.id,
                profile_id: profileId,
                workspace_id: workspaceId,
                tool_id: row.tool_id,
                name: row.name,
                description: row.description,
                config: row.config,
                sort_order: row.sort_order,
                created_at: new Date(row.created_at),
                updated_at: new Date(row.updated_at),
                deleted_at: row.deleted_at ? new Date(row.deleted_at) : null,
                revision: NEXT_REV,
                last_modified_by_device: deviceId,
              })),
            )
            .onConflictDoUpdate({
              target: workspaceTools.id,
              set: fromExcluded(workspaceTools, [
                'name',
                'description',
                'config',
                'sort_order',
                'updated_at',
                'deleted_at',
                'last_modified_by_device',
              ]),
              setWhere: scopeFilter(scope, workspaceTools, workspaceId),
            })
            .returning({ id: workspaceTools.id, revision: workspaceTools.revision }),
        accepted,
        rejected,
      );

      // A tombstone of a row that exists again would delete it on other devices.
      const stored = new Set(accepted.map((a) => `${a.kind}:${a.id}`));
      for (const kind of ['core', 'aspect', 'relation'] as const) {
        const ids = revived
          .filter((r) => r.kind === kind && stored.has(`${kind}:${r.id}`))
          .map((r) => r.id);
        if (ids.length === 0) continue;
        await tx
          .delete(tombstones)
          .where(and(eq(tombstones.kind, kind), inArray(tombstones.id, ids)));
      }

      // Hard deletes: remove the original row and leave a tombstone.
      for (const kind of ['core', 'aspect', 'relation'] as const) {
        const ids: string[] = [];
        for (const row of batch.deletes.filter((d) => d.kind === kind)) {
          const existing = state.rows[kind].get(row.id);
          if (foreign(existing) || foreign(state.tombs.get(`${kind}:${row.id}`))) {
            rejected.push({ kind: 'delete', id: row.id, reason: NOT_ALLOWED });
          } else if (existing && existing.revision > row.base_revision) {
            conflicts.push({ kind: 'delete', id: row.id, server_revision: existing.revision });
          } else {
            ids.push(row.id);
          }
        }
        for (const part of chunks(ids)) {
          const tombs = await deleteRows(tx, writer, kind, part);
          accepted.push(...tombs.map((t) => ({ kind: 'delete' as const, ...t })));
          if (kind === 'core') await deleteDependents(tx, writer, tombs.map((t) => t.id));
        }
      }

      if (accepted.length > 0) {
        await notifyWorkspace(tx, {
          workspace_id: workspaceId,
          profile_id: profileId,
          revision: Math.max(...accepted.map((a) => a.revision)),
        });
      }
      return { accepted, conflicts, rejected };
    });

    if (rejected.length > 0) {
      console.warn(`[sync] refused ${rejected.length} row(s)`, {
        workspace_id: workspaceId,
        device_id: deviceId,
        rows: rejected.slice(0, 20),
      });
    }

    // One aggregate audit row per team push; personal pushes are not audited.
    if (scope.mode === 'user' && accepted.length > 0) {
      const counts = accepted.reduce<Record<string, number>>((acc, a) => {
        acc[a.kind] = (acc[a.kind] ?? 0) + 1;
        return acc;
      }, {});
      void record(ctx, {
        action: 'entity.update',
        target_kind: 'workspace',
        target_id: workspaceId,
        workspace_id: workspaceId,
        payload: { counts, accepted: accepted.length, conflicts: conflicts.length },
      });
    }

    return { accepted, conflicts, rejected };
  });

// ── sync.workspaceList ───────────────────────────────────────────────────────

/**
 * The workspace list of a personal profile. It is small, so it is exchanged as
 * a whole: the device sends its changes and gets every row back. A change based
 * on an old version is not written; the device merges and sends it again.
 */
const workspaceListProcedure = protectedProcedure
  .input(WorkspaceListInputSchema)
  .mutation(async ({ input, ctx }) => {
    const scope = requireSyncScope(ctx.auth);
    if (scope.mode !== 'device') {
      throw new TRPCError({ code: 'FORBIDDEN', message: 'A paired device is required.' });
    }
    const { profileId, userId, deviceId } = scope;

    return db.transaction(async (tx) => {
      await lockWorkspace(tx, `profile:${profileId}`);
      // Devices paired by an older server version have no profile row yet.
      await tx
        .insert(profiles)
        .values({ id: profileId, user_id: userId, name: `Profile ${profileId.slice(0, 8)}` })
        .onConflictDoNothing();

      const known = new Map(
        (
          await tx
            .select({ id: profileWorkspaces.id, revision: profileWorkspaces.revision })
            .from(profileWorkspaces)
            .where(eq(profileWorkspaces.profile_id, profileId))
        ).map((r) => [r.id, r.revision]),
      );
      for (const { base_revision, ...row } of input.workspaces) {
        const revision = known.get(row.id);
        if (revision !== undefined && revision > base_revision) continue;
        const values = {
          ...row,
          profile_id: profileId,
          created_at: new Date(row.created_at),
          updated_at: new Date(row.updated_at),
          deleted_at: row.deleted_at ? new Date(row.deleted_at) : null,
          revision: NEXT_REV,
          last_modified_by_device: deviceId,
        };
        await tx
          .insert(profileWorkspaces)
          .values(values)
          .onConflictDoUpdate({
            target: [profileWorkspaces.profile_id, profileWorkspaces.id],
            set: values,
          });
      }

      const rows = await tx
        .select()
        .from(profileWorkspaces)
        .where(eq(profileWorkspaces.profile_id, profileId))
        .orderBy(profileWorkspaces.sort_order);
      return {
        workspaces: rows.map(
          ({ profile_id: _p, last_modified_by_device: _d, ...r }) => ({
            ...r,
            created_at: r.created_at.toISOString(),
            updated_at: r.updated_at.toISOString(),
            deleted_at: r.deleted_at ? r.deleted_at.toISOString() : null,
          }),
        ),
      };
    });
  });

// ── router ───────────────────────────────────────────────────────────────────

export const syncRouter = t.router({
  pull: pullProcedure,
  push: pushProcedure,
  workspaceList: workspaceListProcedure,
});
