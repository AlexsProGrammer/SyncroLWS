import { eq, and, gt, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client';
import {
  baseEntities,
  entityAspects,
  entityRelations,
  tombstones,
} from '../db/schema';
import {
  SyncPullInputSchema,
  SyncPushInputSchema,
} from '@syncrohws/shared-types';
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

    const cores = await db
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

    const aspects = await db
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

    const relations = await db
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

    const tombs = await db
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

    const allRevs = [
      ...cores.map((r) => r.revision),
      ...aspects.map((r) => r.revision),
      ...relations.map((r) => r.revision),
      ...tombs.map((r) => r.revision),
    ];
    const latest = allRevs.length === 0 ? since : Math.max(...allRevs);
    const has_more =
      cores.length === limit ||
      aspects.length === limit ||
      relations.length === limit ||
      tombs.length === limit;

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
      tombstones: tombs.map((r) => ({
        kind: r.kind as 'core' | 'aspect' | 'relation',
        id: r.id,
        revision: r.revision,
      })),
      latest_revision: latest,
      has_more,
    };
  });

// ── sync.push ─────────────────────────────────────────────────────────────────

type RowKind = 'core' | 'aspect' | 'relation';
type AckKind = RowKind | 'delete';
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const TABLES = {
  core: baseEntities,
  aspect: entityAspects,
  relation: entityRelations,
} as const;

/**
 * State of one id, looked up without any scope filter. `foreign` means the id
 * exists, as a row or a tombstone, outside what the caller may change.
 */
async function lookUp(
  tx: Tx,
  scope: SyncScope,
  kind: RowKind,
  id: string,
  workspaceId: string,
): Promise<{ foreign: boolean; revision: number | null }> {
  const table = TABLES[kind];
  const [row] = await tx
    .select({
      workspace_id: table.workspace_id,
      profile_id: table.profile_id,
      revision: table.revision,
    })
    .from(table)
    .where(eq(table.id, id))
    .limit(1);
  const [tomb] = await tx
    .select({ workspace_id: tombstones.workspace_id, profile_id: tombstones.profile_id })
    .from(tombstones)
    .where(and(eq(tombstones.kind, kind), eq(tombstones.id, id)))
    .limit(1);
  const foreign = [row, tomb].some((r) => r !== undefined && !inScope(scope, r, workspaceId));
  return { foreign, revision: row?.revision ?? null };
}

/** True if any of the entity ids exists outside the caller's scope. */
async function referencesForeignEntity(
  tx: Tx,
  scope: SyncScope,
  ids: string[],
  workspaceId: string,
): Promise<boolean> {
  const rows = await tx
    .select({ workspace_id: baseEntities.workspace_id, profile_id: baseEntities.profile_id })
    .from(baseEntities)
    .where(inArray(baseEntities.id, ids));
  return rows.some((r) => !inScope(scope, r, workspaceId));
}

const pushProcedure = protectedProcedure
  .input(SyncPushInputSchema)
  .mutation(async ({ input, ctx }) => {
    const scope = requireSyncScope(ctx.auth);
    await assertWorkspaceAccess(ctx.auth, scope, input.workspace_id, 'write');

    const workspaceId = input.workspace_id;
    const profileId = scope.mode === 'device' ? scope.profileId : ENTERPRISE_PROFILE_TAG;
    const deviceId = scope.deviceId;

    // All writes run in one transaction, so a partial push is impossible.
    const { accepted, conflicts, rejected } = await db.transaction(async (tx) => {
      const accepted: { kind: AckKind; id: string; revision: number }[] = [];
      const conflicts: { kind: AckKind; id: string; server_revision: number }[] = [];
      /** Not allowed. Deliberately without a reason: it must not reveal whether an id exists. */
      const rejected: { kind: AckKind; id: string }[] = [];

      // Every write below also carries the scope (`setWhere` / `where`), so a
      // row that changes hands between the lookup and the write stays safe.

      // Cores
      for (const row of input.cores) {
        const existing = await lookUp(tx, scope, 'core', row.id, workspaceId);
        if (existing.foreign) {
          rejected.push({ kind: 'core', id: row.id });
          continue;
        }
        if (existing.revision !== null && existing.revision > row.base_revision) {
          conflicts.push({ kind: 'core', id: row.id, server_revision: existing.revision });
          continue;
        }

        const changes = {
          title: row.title,
          description: row.description,
          description_json: row.description_json ?? null,
          color: row.color,
          icon: row.icon,
          tags: row.tags,
          parent_id: row.parent_id,
          updated_at: new Date(row.updated_at),
          deleted_at: row.deleted_at ? new Date(row.deleted_at) : null,
          last_modified_by_device: deviceId,
        };
        const [out] = await tx
          .insert(baseEntities)
          .values({
            ...changes,
            id: row.id,
            profile_id: profileId,
            workspace_id: workspaceId,
            created_at: new Date(row.created_at),
            revision: NEXT_REV,
          })
          .onConflictDoUpdate({
            target: baseEntities.id,
            set: { ...changes, revision: NEXT_REV },
            setWhere: scopeFilter(scope, baseEntities, workspaceId),
          })
          .returning({ revision: baseEntities.revision });
        if (out) accepted.push({ kind: 'core', id: row.id, revision: out.revision });
        else rejected.push({ kind: 'core', id: row.id });
      }

      // Aspects
      for (const row of input.aspects) {
        const existing = await lookUp(tx, scope, 'aspect', row.id, workspaceId);
        if (
          existing.foreign ||
          (await referencesForeignEntity(tx, scope, [row.entity_id], workspaceId))
        ) {
          rejected.push({ kind: 'aspect', id: row.id });
          continue;
        }
        if (existing.revision !== null && existing.revision > row.base_revision) {
          conflicts.push({ kind: 'aspect', id: row.id, server_revision: existing.revision });
          continue;
        }
        const changes = {
          data: row.data,
          tool_instance_id: row.tool_instance_id,
          sort_order: row.sort_order,
          updated_at: new Date(row.updated_at),
          deleted_at: row.deleted_at ? new Date(row.deleted_at) : null,
          last_modified_by_device: deviceId,
        };
        const [out] = await tx
          .insert(entityAspects)
          .values({
            ...changes,
            id: row.id,
            entity_id: row.entity_id,
            profile_id: profileId,
            workspace_id: workspaceId,
            aspect_type: row.aspect_type,
            created_at: new Date(row.created_at),
            revision: NEXT_REV,
          })
          .onConflictDoUpdate({
            target: entityAspects.id,
            set: { ...changes, revision: NEXT_REV },
            setWhere: scopeFilter(scope, entityAspects, workspaceId),
          })
          .returning({ revision: entityAspects.revision });
        if (out) accepted.push({ kind: 'aspect', id: row.id, revision: out.revision });
        else rejected.push({ kind: 'aspect', id: row.id });
      }

      // Relations
      for (const row of input.relations) {
        const existing = await lookUp(tx, scope, 'relation', row.id, workspaceId);
        if (
          existing.foreign ||
          (await referencesForeignEntity(
            tx,
            scope,
            [row.from_entity_id, row.to_entity_id],
            workspaceId,
          ))
        ) {
          rejected.push({ kind: 'relation', id: row.id });
          continue;
        }
        if (existing.revision !== null && existing.revision > row.base_revision) {
          conflicts.push({ kind: 'relation', id: row.id, server_revision: existing.revision });
          continue;
        }
        const changes = { metadata: row.metadata, last_modified_by_device: deviceId };
        const [out] = await tx
          .insert(entityRelations)
          .values({
            ...changes,
            id: row.id,
            profile_id: profileId,
            workspace_id: workspaceId,
            from_entity_id: row.from_entity_id,
            to_entity_id: row.to_entity_id,
            kind: row.kind,
            created_at: new Date(row.created_at),
            revision: NEXT_REV,
          })
          .onConflictDoUpdate({
            target: entityRelations.id,
            set: { ...changes, revision: NEXT_REV },
            setWhere: scopeFilter(scope, entityRelations, workspaceId),
          })
          .returning({ revision: entityRelations.revision });
        if (out) accepted.push({ kind: 'relation', id: row.id, revision: out.revision });
        else rejected.push({ kind: 'relation', id: row.id });
      }

      // Hard deletes → remove the original row and leave a tombstone
      for (const row of input.deletes) {
        const table = TABLES[row.kind];
        const existing = await lookUp(tx, scope, row.kind, row.id, workspaceId);
        if (existing.foreign) {
          rejected.push({ kind: 'delete', id: row.id });
          continue;
        }
        if (existing.revision !== null && existing.revision > row.base_revision) {
          conflicts.push({ kind: 'delete', id: row.id, server_revision: existing.revision });
          continue;
        }
        const removed = await tx
          .delete(table)
          .where(and(eq(table.id, row.id), scopeFilter(scope, table, workspaceId)))
          .returning({ id: table.id });
        if (existing.revision !== null && removed.length === 0) {
          rejected.push({ kind: 'delete', id: row.id });
          continue;
        }
        const [tomb] = await tx
          .insert(tombstones)
          .values({
            kind: row.kind,
            id: row.id,
            profile_id: profileId,
            workspace_id: workspaceId,
            revision: NEXT_REV,
            deleted_at: new Date(),
            last_modified_by_device: deviceId,
          })
          .onConflictDoUpdate({
            target: [tombstones.kind, tombstones.id],
            set: { revision: NEXT_REV, deleted_at: new Date(), last_modified_by_device: deviceId },
            setWhere: scopeFilter(scope, tombstones, workspaceId),
          })
          .returning({ revision: tombstones.revision });
        if (tomb) accepted.push({ kind: 'delete', id: row.id, revision: tomb.revision });
        else rejected.push({ kind: 'delete', id: row.id });
      }

      return { accepted, conflicts, rejected };
    });

    if (rejected.length > 0) {
      console.warn(
        `[sync] rejected ${rejected.length} row(s) outside the caller's scope`,
        { workspace_id: workspaceId, device_id: deviceId, rows: rejected.slice(0, 20) },
      );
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

// ── router ───────────────────────────────────────────────────────────────────

export const syncRouter = t.router({
  pull: pullProcedure,
  push: pushProcedure,
});
