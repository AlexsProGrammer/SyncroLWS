/**
 * entityStore — central CRUD layer for the hybrid multi-aspect entity model
 * introduced in Phase A.
 *
 * A *base entity* carries shared core fields (title, description, color, icon,
 * tags) plus 0..N aspects. Each aspect gives the entity a tool-specific
 * personality (note / task / calendar_event / …). Editing in any tool edits
 * the same root.
 *
 * All mutations emit events on the global Event Bus so other modules stay in
 * sync without direct imports.
 *
 * NOTE: as of Phase F the legacy `base_entities.type` / `payload` / `metadata`
 * columns have been dropped. All aspect data lives in `entity_aspects`; the
 * `core:*` and `aspect:*` event-bus events are the only update channel.
 */

import { assertCanMutate } from './permissions';
import { listToolRows } from './toolInstances';
import { executeBatch, getCurrentWorkspaceId, getWorkspaceDB, type Statement, type WorkspaceHandle } from './db';
import { eventBus } from './events';
import { useSyncStore } from '@/store/syncStore';
import { useWorkspaceStore } from '@/store/workspaceStore';
import type {
  AspectType,
  EntityAspect,
  EntityCore,
  EntityRelation,
  HybridEntity,
  RelationKind,
} from '@syncrohws/shared-types';
import { ASPECT_DATA_SCHEMAS } from '@syncrohws/shared-types';

// ── Helpers ──────────────────────────────────────────────────────────────────

function nowIso(): string {
  return new Date().toISOString();
}

function uuid(): string {
  return crypto.randomUUID();
}

interface CoreRow {
  id: string;
  title: string;
  description: string;
  description_json: string | null;
  color: string;
  icon: string;
  tags: string;
  parent_id: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

interface AspectRow {
  id: string;
  entity_id: string;
  aspect_type: string;
  data: string;
  tool_instance_id: string | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

interface RelationRow {
  id: string;
  from_entity_id: string;
  to_entity_id: string;
  kind: string;
  metadata: string;
  created_at: string;
}

function rowToCore(row: CoreRow): EntityCore {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    description_json: row.description_json ?? undefined,
    color: row.color,
    icon: row.icon,
    tags: JSON.parse(row.tags) as string[],
    parent_id: row.parent_id,
    created_at: row.created_at,
    updated_at: row.updated_at,
    deleted_at: row.deleted_at,
  };
}

function rowToAspect(row: AspectRow): EntityAspect {
  return {
    id: row.id,
    entity_id: row.entity_id,
    aspect_type: row.aspect_type as AspectType,
    data: JSON.parse(row.data) as Record<string, unknown>,
    tool_instance_id: row.tool_instance_id,
    sort_order: row.sort_order,
    created_at: row.created_at,
    updated_at: row.updated_at,
    deleted_at: row.deleted_at,
  };
}

function rowToRelation(row: RelationRow): EntityRelation {
  return {
    id: row.id,
    from_entity_id: row.from_entity_id,
    to_entity_id: row.to_entity_id,
    kind: row.kind as RelationKind,
    metadata: JSON.parse(row.metadata) as Record<string, unknown>,
    created_at: row.created_at,
  };
}

/** Validate aspect.data against the registered Zod schema for its type. */
function validateAspectData(
  type: AspectType,
  data: Record<string, unknown>,
): Record<string, unknown> {
  const schema = ASPECT_DATA_SCHEMAS[type];
  // Keys this version does not know are kept: a newer device wrote them.
  return { ...data, ...(schema.parse(data) as Record<string, unknown>) };
}

/**
 * Phase I: nudge the sync engine. INSERTs already start with `dirty = 1`
 * (column default), UPDATEs explicitly set `dirty = 1` in the SET clause, and
 * hard-deletes write into `sync_tombstones`. This helper just wakes the
 * engine via the event bus.
 */
function notifyDirty(): void {
  eventBus.emit('sync:dirty', undefined);
}

// Writes take an optional `ws` for a workspace other than the open one (a timer
// that was started there). Views of the open one must not hear about those.
const dbOf = (ws?: WorkspaceHandle) => ws?.db ?? getWorkspaceDB();
const batchOf = (ws?: WorkspaceHandle) => ws?.batch ?? executeBatch;
const isOpen = (ws?: WorkspaceHandle) => !ws || ws.workspaceId === getCurrentWorkspaceId();

/** Record a hard-delete in `sync_tombstones` so the next push tells the server. */
async function recordTombstone(
  kind: 'core' | 'aspect' | 'relation',
  id: string,
  base_revision: number,
): Promise<void> {
  const db = getWorkspaceDB();
  await db.execute(
    `INSERT INTO sync_tombstones (kind, id, revision, dirty, base_revision, deleted_at)
     VALUES (?, ?, 0, 1, ?, ?)
     ON CONFLICT(kind, id) DO UPDATE SET dirty = 1, base_revision = excluded.base_revision, deleted_at = excluded.deleted_at`,
    [kind, id, base_revision, nowIso()],
  );
}

// ── Core CRUD ────────────────────────────────────────────────────────────────

export interface CreateEntityInput {
  core: Partial<Omit<EntityCore, 'id' | 'created_at' | 'updated_at' | 'deleted_at'>>;
  aspects?: Array<{
    aspect_type: AspectType;
    data?: Record<string, unknown>;
    tool_instance_id?: string | null;
    sort_order?: number;
  }>;
}

/** Create a new base entity, optionally seeding it with aspects. */
export async function createEntity(
  input: CreateEntityInput,
  ws?: WorkspaceHandle,
): Promise<HybridEntity> {
  assertCanMutate(ws?.workspaceId);
  const now = nowIso();
  const core: EntityCore = {
    id: uuid(),
    title: input.core.title ?? '',
    description: input.core.description ?? '',
    description_json: input.core.description_json,
    color: input.core.color ?? '#6366f1',
    icon: input.core.icon ?? 'box',
    tags: input.core.tags ?? [],
    parent_id: input.core.parent_id ?? null,
    created_at: now,
    updated_at: now,
    deleted_at: null,
  };

  // Phase F: legacy `type` / `payload` / `metadata` columns have been dropped.
  // Aspect data lives exclusively in `entity_aspects`.

  // Validate everything before the first write, then write all or nothing.
  const aspects = (input.aspects ?? []).map((a) => buildAspect(core.id, a));

  await batchOf(ws)([
    {
      sql: `INSERT INTO base_entities
              (id, title, description, description_json, color, icon, tags, parent_id, created_at, updated_at, deleted_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      params: [
        core.id,
        core.title,
        core.description,
        core.description_json ?? null,
        core.color,
        core.icon,
        JSON.stringify(core.tags),
        core.parent_id,
        core.created_at,
        core.updated_at,
      ],
    },
    ...aspects.map(insertStatement),
  ]);

  if (isOpen(ws)) eventBus.emit('core:created', { core, aspects });
  notifyDirty();
  return { core, aspects };
}

/** Fetch a single entity (core + all live aspects). Returns null if missing or soft-deleted. */
export async function getEntity(id: string, ws?: WorkspaceHandle): Promise<HybridEntity | null> {
  const db = dbOf(ws);
  const rows = await db.select<CoreRow[]>(
    `SELECT id, title, description, description_json, color, icon, tags, parent_id, created_at, updated_at, deleted_at
       FROM base_entities WHERE id = ? AND deleted_at IS NULL LIMIT 1`,
    [id],
  );
  if (!rows[0]) return null;
  const core = rowToCore(rows[0]);

  const aspectRows = await db.select<AspectRow[]>(
    `SELECT id, entity_id, aspect_type, data, tool_instance_id, sort_order, created_at, updated_at, deleted_at
       FROM entity_aspects
       WHERE entity_id = ? AND deleted_at IS NULL
       ORDER BY sort_order ASC, created_at ASC`,
    [id],
  );
  return { core, aspects: aspectRows.map(rowToAspect) };
}

/** Ids per query, well below SQLite's limit on parameters. */
const CHUNK = 500;

/**
 * Many entities with one query for the cores and one for the aspects. In the
 * order of `ids`; missing and deleted ones are left out.
 */
export async function getEntities(ids: readonly string[], ws?: WorkspaceHandle): Promise<HybridEntity[]> {
  const db = dbOf(ws);
  const found = new Map<string, HybridEntity>();
  for (let at = 0; at < ids.length; at += CHUNK) {
    const chunk = ids.slice(at, at + CHUNK);
    const marks = chunk.map(() => '?').join(', ');
    const cores = await db.select<CoreRow[]>(
      `SELECT id, title, description, description_json, color, icon, tags, parent_id, created_at, updated_at, deleted_at
         FROM base_entities WHERE id IN (${marks}) AND deleted_at IS NULL`,
      chunk,
    );
    for (const row of cores) found.set(row.id, { core: rowToCore(row), aspects: [] });
    const aspects = await db.select<AspectRow[]>(
      `SELECT id, entity_id, aspect_type, data, tool_instance_id, sort_order, created_at, updated_at, deleted_at
         FROM entity_aspects WHERE entity_id IN (${marks}) AND deleted_at IS NULL
         ORDER BY sort_order ASC, created_at ASC`,
      chunk,
    );
    for (const row of aspects) found.get(row.entity_id)?.aspects.push(rowToAspect(row));
  }
  return ids.flatMap((id) => found.get(id) ?? []);
}

export interface CoreUpdate {
  title?: string;
  description?: string;
  description_json?: string | null;
  color?: string;
  icon?: string;
  tags?: string[];
  parent_id?: string | null;
}

/** Patch shared core fields; emits `core:updated`. */
export async function updateCore(id: string, patch: CoreUpdate): Promise<EntityCore> {
  assertCanMutate();
  const db = getWorkspaceDB();
  const sets: string[] = [];
  const params: unknown[] = [];

  if (patch.title !== undefined) { sets.push('title = ?'); params.push(patch.title); }
  if (patch.description !== undefined) { sets.push('description = ?'); params.push(patch.description); }
  if (patch.description_json !== undefined) { sets.push('description_json = ?'); params.push(patch.description_json); }
  if (patch.color !== undefined) { sets.push('color = ?'); params.push(patch.color); }
  if (patch.icon !== undefined) { sets.push('icon = ?'); params.push(patch.icon); }
  if (patch.tags !== undefined) { sets.push('tags = ?'); params.push(JSON.stringify(patch.tags)); }
  if (patch.parent_id !== undefined) { sets.push('parent_id = ?'); params.push(patch.parent_id); }

  const updated_at = nowIso();
  sets.push('updated_at = ?'); params.push(updated_at);
  sets.push('dirty = 1', 'edit_seq = edit_seq + 1');
  params.push(id);

  await db.execute(`UPDATE base_entities SET ${sets.join(', ')} WHERE id = ?`, params);

  const fresh = await getEntity(id);
  if (!fresh) throw new Error(`[entityStore] entity ${id} disappeared during update`);
  eventBus.emit('core:updated', { core: fresh.core });
  notifyDirty();
  return fresh.core;
}

/** Soft-delete an entity and all of its aspects. */
export async function softDeleteEntity(id: string, ws?: WorkspaceHandle): Promise<void> {
  assertCanMutate(ws?.workspaceId);
  const now = nowIso();
  await batchOf(ws)([
    {
      sql: `UPDATE base_entities SET deleted_at = ?, updated_at = ?, dirty = 1, edit_seq = edit_seq + 1 WHERE id = ?`,
      params: [now, now, id],
    },
    {
      sql: `UPDATE entity_aspects SET deleted_at = ?, updated_at = ?, dirty = 1, edit_seq = edit_seq + 1
             WHERE entity_id = ? AND deleted_at IS NULL`,
      params: [now, now, id],
    },
  ]);
  if (isOpen(ws)) eventBus.emit('core:deleted', { id });
  notifyDirty();
}

// ── Aspect CRUD ──────────────────────────────────────────────────────────────

interface AspectInput {
  aspect_type: AspectType;
  data?: Record<string, unknown>;
  tool_instance_id?: string | null;
  sort_order?: number;
}

/** A validated aspect that is not stored yet. */
function buildAspect(entity_id: string, input: AspectInput): EntityAspect {
  const now = nowIso();
  return {
    id: uuid(),
    entity_id,
    aspect_type: input.aspect_type,
    data: validateAspectData(input.aspect_type, input.data ?? {}),
    tool_instance_id: input.tool_instance_id ?? null,
    sort_order: input.sort_order ?? 0,
    created_at: now,
    updated_at: now,
    deleted_at: null,
  };
}

function insertStatement(aspect: EntityAspect): Statement {
  return {
    sql: `INSERT INTO entity_aspects
            (id, entity_id, aspect_type, data, tool_instance_id, sort_order, created_at, updated_at, deleted_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
    params: [
      aspect.id,
      aspect.entity_id,
      aspect.aspect_type,
      JSON.stringify(aspect.data),
      aspect.tool_instance_id,
      aspect.sort_order,
      aspect.created_at,
      aspect.updated_at,
    ],
  };
}

/**
 * Store an aspect. A removed one keeps its row (and its place in the unique
 * index), so adding it again restores that row with the new data. Its id and
 * revision stay, which lets the change sync as an ordinary edit.
 */
async function insertAspect(
  entity_id: string,
  input: AspectInput,
  ws?: WorkspaceHandle,
): Promise<EntityAspect> {
  const db = dbOf(ws);
  const aspect = buildAspect(entity_id, input);
  const removed = await db.select<{ id: string; created_at: string }[]>(
    `SELECT id, created_at FROM entity_aspects
      WHERE entity_id = ? AND aspect_type = ? AND IFNULL(tool_instance_id, '') = ?
        AND deleted_at IS NOT NULL LIMIT 1`,
    [entity_id, aspect.aspect_type, aspect.tool_instance_id ?? ''],
  );
  if (removed[0]) {
    await db.execute(
      `UPDATE entity_aspects
          SET data = ?, sort_order = ?, updated_at = ?, deleted_at = NULL, dirty = 1, edit_seq = edit_seq + 1
        WHERE id = ?`,
      [JSON.stringify(aspect.data), aspect.sort_order, aspect.updated_at, removed[0].id],
    );
    return { ...aspect, id: removed[0].id, created_at: removed[0].created_at };
  }

  const statement = insertStatement(aspect);
  await db.execute(statement.sql, statement.params);
  return aspect;
}

/** Add a new aspect to an existing entity. Emits `aspect:added`. */
export async function addAspect(
  entity_id: string,
  input: AspectInput,
): Promise<EntityAspect> {
  assertCanMutate();
  const aspect = await insertAspect(entity_id, input);
  eventBus.emit('aspect:added', { aspect });
  notifyDirty();
  return aspect;
}

export interface AspectUpdate {
  data?: Record<string, unknown>;
  tool_instance_id?: string | null;
  sort_order?: number;
}

/** Patch an aspect. `data` is merged into the existing data and re-validated. */
export async function updateAspect(
  aspect_id: string,
  patch: AspectUpdate,
  ws?: WorkspaceHandle,
): Promise<EntityAspect> {
  assertCanMutate(ws?.workspaceId);
  const db = dbOf(ws);
  const rows = await db.select<AspectRow[]>(
    `SELECT id, entity_id, aspect_type, data, tool_instance_id, sort_order, created_at, updated_at, deleted_at
       FROM entity_aspects WHERE id = ? LIMIT 1`,
    [aspect_id],
  );
  if (!rows[0]) throw new Error(`[entityStore] aspect ${aspect_id} not found`);
  const existing = rowToAspect(rows[0]);

  const merged: Record<string, unknown> = patch.data
    ? validateAspectData(existing.aspect_type, { ...existing.data, ...patch.data })
    : existing.data;

  const updated_at = nowIso();
  const tool_instance_id = patch.tool_instance_id ?? existing.tool_instance_id;
  const sort_order = patch.sort_order ?? existing.sort_order;

  await db.execute(
    `UPDATE entity_aspects
       SET data = ?, tool_instance_id = ?, sort_order = ?, updated_at = ?, dirty = 1, edit_seq = edit_seq + 1
     WHERE id = ?`,
    [JSON.stringify(merged), tool_instance_id, sort_order, updated_at, aspect_id],
  );

  const next: EntityAspect = {
    ...existing,
    data: merged,
    tool_instance_id,
    sort_order,
    updated_at,
  };
  if (isOpen(ws)) eventBus.emit('aspect:updated', { aspect: next });
  notifyDirty();
  return next;
}

/** Soft-delete a single aspect. Emits `aspect:removed`. */
export async function removeAspect(aspect_id: string, ws?: WorkspaceHandle): Promise<void> {
  assertCanMutate(ws?.workspaceId);
  const db = dbOf(ws);
  const rows = await db.select<AspectRow[]>(
    `SELECT id, entity_id, aspect_type FROM entity_aspects WHERE id = ? LIMIT 1`,
    [aspect_id],
  );
  if (!rows[0]) return;
  const now = nowIso();
  await db.execute(
    `UPDATE entity_aspects SET deleted_at = ?, updated_at = ?, dirty = 1, edit_seq = edit_seq + 1 WHERE id = ?`,
    [now, now, aspect_id],
  );
  if (isOpen(ws)) eventBus.emit('aspect:removed', {
    id: rows[0].id,
    entity_id: rows[0].entity_id,
    aspect_type: rows[0].aspect_type as AspectType,
  });
  notifyDirty();
}

// ── Querying ─────────────────────────────────────────────────────────────────

export interface ListByAspectOptions {
  /** Restrict to aspects on a specific tool instance (kanban board / calendar). */
  tool_instance_id?: string | null;
  /** Maximum rows to return. */
  limit?: number;
  offset?: number;
  /** Default: the manual order. `start` is the start time in the aspect data. */
  orderBy?: { field: 'sort_order' | 'created_at' | 'start'; direction?: 'asc' | 'desc' };
  /** Only aspects whose `start` is at or after this moment … */
  from?: string;
  /** … and before this one. */
  to?: string;
  /** Another workspace than the open one. */
  ws?: WorkspaceHandle;
}

export interface AspectWithCore {
  core: EntityCore;
  aspect: EntityAspect;
}

/**
 * List all *live* aspects of a given type, joined with their core record.
 * Drives every module's main list view (Notes list, Kanban board, Calendar, …).
 */
export async function listByAspect(
  aspect_type: AspectType,
  options: ListByAspectOptions = {},
): Promise<AspectWithCore[]> {
  const db = dbOf(options.ws);
  const params: unknown[] = [aspect_type];
  let toolFilter = '';
  if (options.tool_instance_id !== undefined) {
    if (options.tool_instance_id === null) {
      toolFilter = ' AND a.tool_instance_id IS NULL';
    } else {
      toolFilter = ' AND a.tool_instance_id = ?';
      params.push(options.tool_instance_id);
    }
  }

  if (options.from !== undefined) {
    toolFilter += ` AND json_extract(a.data, '$.start') >= ?`;
    params.push(options.from);
  }
  if (options.to !== undefined) {
    toolFilter += ` AND json_extract(a.data, '$.start') < ?`;
    params.push(options.to);
  }

  const direction = options.orderBy?.direction === 'desc' ? 'DESC' : 'ASC';
  const order = {
    sort_order: `a.sort_order ${direction}, a.created_at ${direction}`,
    created_at: `a.created_at ${direction}`,
    start: `json_extract(a.data, '$.start') ${direction}, a.created_at ${direction}`,
  }[options.orderBy?.field ?? 'sort_order'];

  let limitClause = '';
  if (options.limit !== undefined) {
    limitClause = ' LIMIT ?';
    params.push(options.limit);
    if (options.offset !== undefined) {
      limitClause += ' OFFSET ?';
      params.push(options.offset);
    }
  }

  const rows = await db.select<(CoreRow & AspectRow & { a_id: string; b_id: string })[]>(
    `SELECT
       b.id          AS b_id,
       b.title       AS title,
       b.description AS description,
       b.description_json AS description_json,
       b.color       AS color,
       b.icon        AS icon,
       b.tags        AS tags,
       b.parent_id   AS parent_id,
       b.created_at  AS created_at,
       b.updated_at  AS updated_at,
       b.deleted_at  AS deleted_at,
       a.id          AS a_id,
       a.entity_id   AS entity_id,
       a.aspect_type AS aspect_type,
       a.data        AS data,
       a.tool_instance_id AS tool_instance_id,
       a.sort_order  AS sort_order
     FROM entity_aspects a
     INNER JOIN base_entities b ON b.id = a.entity_id
     WHERE a.aspect_type = ?
       AND a.deleted_at IS NULL
       AND b.deleted_at IS NULL${toolFilter}
     ORDER BY ${order}${limitClause}`,
    params,
  );

  return rows.map((r) => ({
    core: {
      id: r.b_id,
      title: r.title,
      description: r.description,
      description_json: r.description_json ?? undefined,
      color: r.color,
      icon: r.icon,
      tags: JSON.parse(r.tags) as string[],
      parent_id: r.parent_id,
      created_at: r.created_at,
      updated_at: r.updated_at,
      deleted_at: r.deleted_at,
    },
    aspect: {
      id: r.a_id,
      entity_id: r.entity_id,
      aspect_type: r.aspect_type as AspectType,
      data: JSON.parse(r.data) as Record<string, unknown>,
      tool_instance_id: r.tool_instance_id,
      sort_order: r.sort_order,
      created_at: r.created_at,
      updated_at: r.updated_at,
      deleted_at: null,
    },
  }));
}

// ── Relations ────────────────────────────────────────────────────────────────

/** Create a soft link between two entities. Emits `relation:added`. */
export async function addRelation(
  from_entity_id: string,
  to_entity_id: string,
  kind: RelationKind,
  metadata: Record<string, unknown> = {},
  ws?: WorkspaceHandle,
): Promise<EntityRelation> {
  assertCanMutate(ws?.workspaceId);
  const db = dbOf(ws);
  const relation: EntityRelation = {
    id: uuid(),
    from_entity_id,
    to_entity_id,
    kind,
    metadata,
    created_at: nowIso(),
  };
  await db.execute(
    `INSERT INTO entity_relations
       (id, from_entity_id, to_entity_id, kind, metadata, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      relation.id,
      relation.from_entity_id,
      relation.to_entity_id,
      relation.kind,
      JSON.stringify(relation.metadata),
      relation.created_at,
    ],
  );
  if (isOpen(ws)) eventBus.emit('relation:added', { relation });
  notifyDirty();
  return relation;
}

/** Remove a relation by id. Emits `relation:removed`. */
export async function removeRelation(id: string): Promise<void> {
  assertCanMutate();
  const db = getWorkspaceDB();
  const rows = await db.select<(RelationRow & { revision: number })[]>(
    `SELECT id, from_entity_id, to_entity_id, revision FROM entity_relations WHERE id = ? LIMIT 1`,
    [id],
  );
  if (!rows[0]) return;
  await db.execute(`DELETE FROM entity_relations WHERE id = ?`, [id]);
  await recordTombstone('relation', id, rows[0].revision ?? 0);
  eventBus.emit('relation:removed', {
    id: rows[0].id,
    from_entity_id: rows[0].from_entity_id,
    to_entity_id: rows[0].to_entity_id,
  });
  notifyDirty();
}

export type RelationDirection = 'outgoing' | 'incoming' | 'both';

export interface ListRelationsOptions {
  kind?: RelationKind;
  direction?: RelationDirection;
}

/** List relations touching `entity_id`. Defaults to direction='both'. */
export async function listRelations(
  entity_id: string,
  options: ListRelationsOptions = {},
): Promise<EntityRelation[]> {
  const db = getWorkspaceDB();
  const direction = options.direction ?? 'both';
  const params: unknown[] = [];
  let where: string;

  if (direction === 'outgoing') {
    where = `from_entity_id = ?`;
    params.push(entity_id);
  } else if (direction === 'incoming') {
    where = `to_entity_id = ?`;
    params.push(entity_id);
  } else {
    where = `(from_entity_id = ? OR to_entity_id = ?)`;
    params.push(entity_id, entity_id);
  }

  if (options.kind) {
    where += ` AND kind = ?`;
    params.push(options.kind);
  }

  const rows = await db.select<RelationRow[]>(
    `SELECT id, from_entity_id, to_entity_id, kind, metadata, created_at
       FROM entity_relations WHERE ${where} ORDER BY created_at DESC`,
    params,
  );
  return rows.map(rowToRelation);
}

// ── Tool instance data ───────────────────────────────────────────────────────

export interface ToolInstanceUsage {
  /** Live aspects on this tool instance. */
  total: number;
  byType: Partial<Record<AspectType, number>>;
  /** Of those entries, how many live on elsewhere, by the type they have there. */
  keptElsewhere: Partial<Record<AspectType, number>>;
}

function toCounts(rows: { aspect_type: string; n: number }[]): Partial<Record<AspectType, number>> {
  return Object.fromEntries(rows.map((r) => [r.aspect_type, r.n]));
}

const LIVE_ON_INSTANCE = `
  FROM entity_aspects a
  INNER JOIN base_entities b ON b.id = a.entity_id AND b.deleted_at IS NULL
  WHERE a.tool_instance_id = ? AND a.deleted_at IS NULL`;

/** What resetting or removing a tool instance would touch. */
export async function getToolInstanceUsage(toolInstanceId: string): Promise<ToolInstanceUsage> {
  const db = getWorkspaceDB();
  const byType = await db.select<{ aspect_type: string; n: number }[]>(
    `SELECT a.aspect_type AS aspect_type, COUNT(*) AS n ${LIVE_ON_INSTANCE} GROUP BY a.aspect_type`,
    [toolInstanceId],
  );
  const kept = await db.select<{ aspect_type: string; n: number }[]>(
    `SELECT o.aspect_type AS aspect_type, COUNT(DISTINCT o.entity_id) AS n
       FROM entity_aspects o
      WHERE o.deleted_at IS NULL AND IFNULL(o.tool_instance_id, '') <> ?
        AND o.entity_id IN (SELECT a.entity_id ${LIVE_ON_INSTANCE})
      GROUP BY o.aspect_type`,
    [toolInstanceId, toolInstanceId],
  );
  return {
    total: byType.reduce((sum, r) => sum + r.n, 0),
    byType: toCounts(byType),
    keptElsewhere: toCounts(kept),
  };
}

async function liveAspectsOn(toolInstanceId: string): Promise<AspectRow[]> {
  return getWorkspaceDB().select<AspectRow[]>(
    `SELECT a.* ${LIVE_ON_INSTANCE}`,
    [toolInstanceId],
  );
}

/**
 * Delete the data of one tool instance. An entry that is also used elsewhere
 * only loses its aspect here; the others are deleted as a whole.
 */
export async function deleteToolInstanceData(toolInstanceId: string): Promise<void> {
  assertCanMutate();
  const db = getWorkspaceDB();
  for (const aspect of await liveAspectsOn(toolInstanceId)) {
    await removeAspect(aspect.id);
    const rest = await db.select<{ n: number }[]>(
      `SELECT COUNT(*) AS n FROM entity_aspects WHERE entity_id = ? AND deleted_at IS NULL`,
      [aspect.entity_id],
    );
    if (rest[0]?.n === 0) await softDeleteEntity(aspect.entity_id);
  }
}

/** Move all entries of one tool instance to another instance of the same tool. */
export async function moveToolInstanceData(fromId: string, toId: string): Promise<void> {
  assertCanMutate();
  for (const row of await liveAspectsOn(fromId)) await moveAspect(row, toId);
}

async function moveAspect(row: AspectRow, toId: string): Promise<void> {
  const target = await getWorkspaceDB().select<{ deleted_at: string | null }[]>(
    `SELECT deleted_at FROM entity_aspects
      WHERE entity_id = ? AND aspect_type = ? AND tool_instance_id = ? LIMIT 1`,
    [row.entity_id, row.aspect_type, toId],
  );
  if (!target[0]) {
    await updateAspect(row.id, { tool_instance_id: toId });
    return;
  }
  // The entry has had a place on the target already: only one row is allowed.
  if (target[0].deleted_at) {
    const moved = rowToAspect(row);
    await addAspect(row.entity_id, { ...moved, tool_instance_id: toId });
  }
  await removeAspect(row.id);
}

// ── Time logs ────────────────────────────────────────────────────────────────

/** Time logs without an end: running timers, or ones that were lost. */
export async function listOpenTimeLogs(): Promise<AspectWithCore[]> {
  const rows = await getWorkspaceDB().select<{ entity_id: string; id: string }[]>(
    `SELECT a.id AS id, a.entity_id AS entity_id FROM entity_aspects a
       INNER JOIN base_entities b ON b.id = a.entity_id AND b.deleted_at IS NULL
      WHERE a.aspect_type = 'time_log' AND a.deleted_at IS NULL
        AND json_extract(a.data, '$.end') IS NULL
      ORDER BY json_extract(a.data, '$.start') DESC`,
  );
  const found: AspectWithCore[] = [];
  for (const row of rows) {
    const entity = await getEntity(row.entity_id);
    const aspect = entity?.aspects.find((a) => a.id === row.id);
    if (entity && aspect) found.push({ core: entity.core, aspect });
  }
  return found;
}

/** Time logs on no time tracker, or on a pomodoro: they show up in no list. */
export async function listMisplacedTimeLogs(): Promise<AspectRow[]> {
  return getWorkspaceDB().select<AspectRow[]>(
    `SELECT a.* FROM entity_aspects a
       INNER JOIN base_entities b ON b.id = a.entity_id AND b.deleted_at IS NULL
       LEFT JOIN workspace_tools t ON t.id = a.tool_instance_id
      WHERE a.aspect_type = 'time_log' AND a.deleted_at IS NULL
        AND (a.tool_instance_id IS NULL OR t.tool_id = 'pomodoro')`,
  );
}

export async function moveTimeLogs(rows: AspectRow[], toId: string): Promise<void> {
  assertCanMutate();
  for (const row of rows) await moveAspect(row, toId);
}

// ── Cleanup of half-created entries ──────────────────────────────────────────

/**
 * Entries left behind by an earlier bug in `createEntity`: titled "New event",
 * without any aspect, description or relation.
 */
export async function findEmptyEvents(): Promise<string[]> {
  const rows = await getWorkspaceDB().select<{ id: string }[]>(
    `SELECT b.id AS id FROM base_entities b
      WHERE b.deleted_at IS NULL AND b.title = 'New event' AND b.description = ''
        AND NOT EXISTS (SELECT 1 FROM entity_aspects a
                         WHERE a.entity_id = b.id AND a.deleted_at IS NULL)
        AND NOT EXISTS (SELECT 1 FROM entity_relations r
                         WHERE r.from_entity_id = b.id OR r.to_entity_id = b.id)`,
  );
  return rows.map((r) => r.id);
}

/** Entries that record nothing but a break. Breaks are not saved any more. */
export async function findBreakEntries(): Promise<string[]> {
  const rows = await getWorkspaceDB().select<{ id: string }[]>(
    `SELECT b.id AS id FROM base_entities b
       JOIN entity_aspects a ON a.entity_id = b.id AND a.deleted_at IS NULL
      WHERE b.deleted_at IS NULL AND a.aspect_type = 'pomodoro_session'
        AND json_extract(a.data, '$.phase') IN ('short_break', 'long_break')
        AND NOT EXISTS (SELECT 1 FROM entity_aspects o WHERE o.entity_id = b.id
                         AND o.deleted_at IS NULL AND o.aspect_type <> 'pomodoro_session')`,
  );
  return rows.map((r) => r.id);
}

// ── Canvas documents ─────────────────────────────────────────────────────────

/** A UUID derived from `seed`, so that every device uses the same one. */
async function derivedId(seed: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(seed));
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `4${hex.slice(13, 16)}`,
    `8${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join('-');
}

export interface StoredCanvas {
  aspectId: string;
  entityId: string;
  /** The stored JSON of `CanvasDocumentAspectData`. */
  data: string;
  revision: number;
}

export async function loadCanvasDocument(
  ws: WorkspaceHandle,
  toolInstanceId: string,
): Promise<StoredCanvas | null> {
  const [row] = await ws.db.select<
    { id: string; entity_id: string; data: string; revision: number }[]
  >(
    `SELECT a.id AS id, a.entity_id AS entity_id, a.data AS data, a.revision AS revision
       FROM entity_aspects a
       INNER JOIN base_entities b ON b.id = a.entity_id AND b.deleted_at IS NULL
      WHERE a.aspect_type = 'canvas_document' AND a.tool_instance_id = ? AND a.deleted_at IS NULL
      ORDER BY a.created_at LIMIT 1`,
    [toolInstanceId],
  );
  return row
    ? { aspectId: row.id, entityId: row.entity_id, data: row.data, revision: row.revision }
    : null;
}

export interface SaveCanvasInput {
  toolInstanceId: string;
  title: string;
  document: Record<string, unknown>;
  /**
   * The stored JSON this drawing started from. If the row holds something else
   * now, another device changed it meanwhile, and the user has to choose.
   */
  base?: string | null;
  /** Delete the rows of the old storage in the same transaction. */
  removeShapes?: boolean;
}

/** Store the drawing of one canvas. Returns the stored JSON. */
export async function saveCanvasDocument(
  ws: WorkspaceHandle,
  input: SaveCanvasInput,
): Promise<string> {
  assertCanMutate();
  const data = JSON.stringify(validateAspectData('canvas_document', input.document));
  const stored = await loadCanvasDocument(ws, input.toolInstanceId);
  // A copied or imported canvas has other ids: keep what is stored.
  const entityId = stored?.entityId ?? (await derivedId(`canvas:${input.toolInstanceId}`));
  const aspectId = stored?.aspectId ?? (await derivedId(`canvas-document:${input.toolInstanceId}`));
  const now = nowIso();
  const statements: Statement[] = [
    {
      sql: `INSERT INTO base_entities
              (id, title, description, color, icon, tags, created_at, updated_at)
            VALUES (?, ?, '', '#6366f1', 'canvas', '[]', ?, ?)
            ON CONFLICT(id) DO UPDATE SET title = excluded.title, updated_at = excluded.updated_at,
              deleted_at = NULL, dirty = 1, edit_seq = edit_seq + 1
            WHERE title <> excluded.title OR deleted_at IS NOT NULL`,
      params: [entityId, input.title, now, now],
    },
    {
      sql: `INSERT INTO entity_aspects
              (id, entity_id, aspect_type, data, tool_instance_id, sort_order, created_at, updated_at)
            VALUES (?, ?, 'canvas_document', ?, ?, 0, ?, ?)
            ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at,
              deleted_at = NULL, dirty = 1, edit_seq = edit_seq + 1`,
      params: [aspectId, entityId, data, input.toolInstanceId, now, now],
    },
  ];

  if (stored && input.base !== undefined && stored.data !== input.base) {
    const [row] = await ws.db.select<Record<string, unknown>[]>(
      `SELECT id, entity_id, aspect_type, data, tool_instance_id, sort_order, created_at,
              updated_at, deleted_at, revision
         FROM entity_aspects WHERE id = ?`,
      [aspectId],
    );
    statements.push({
      sql: `INSERT OR REPLACE INTO sync_conflicts (kind, id, remote_json, remote_revision, detected_at)
            VALUES ('aspect', ?, ?, ?, ?)`,
      params: [
        aspectId,
        JSON.stringify({ ...row, data: JSON.parse(row!['data'] as string) }),
        stored.revision,
        now,
      ],
    });
  }

  if (input.removeShapes) {
    const shapes = `aspect_type = 'canvas_shape' AND tool_instance_id = ? AND deleted_at IS NULL`;
    statements.push(
      {
        // Entries that are nothing but a shape go as a whole.
        sql: `UPDATE base_entities SET deleted_at = ?, updated_at = ?, dirty = 1, edit_seq = edit_seq + 1
               WHERE deleted_at IS NULL
                 AND id IN (SELECT entity_id FROM entity_aspects WHERE ${shapes})
                 AND id NOT IN (SELECT entity_id FROM entity_aspects
                                 WHERE aspect_type <> 'canvas_shape' AND deleted_at IS NULL)`,
        params: [now, now, input.toolInstanceId],
      },
      {
        sql: `UPDATE entity_aspects SET deleted_at = ?, updated_at = ?, dirty = 1, edit_seq = edit_seq + 1
               WHERE ${shapes}`,
        params: [now, now, input.toolInstanceId],
      },
    );
  }

  await ws.batch(statements);
  notifyDirty();
  return data;
}

// ── Workspace tool instances ─────────────────────────────────────────────────

export interface ToolInstance {
  id: string;
  tool_id: string;
  name: string;
  description: string;
  config: Record<string, unknown>;
  sort_order: number;
  created_at: string;
}

interface ToolInstanceRow {
  id: string;
  tool_id: string;
  name: string;
  description: string;
  config: string;
  sort_order: number;
  created_at: string;
}

/**
 * List workspace tool instances, optionally filtered by tool_id.
 * Used by `AddAspectDialog` to let the user pick a target board / calendar
 * when attaching an aspect that requires a tool instance scope.
 */
export async function listToolInstances(tool_id?: string): Promise<ToolInstance[]> {
  const rows = await listToolRows(tool_id);
  return rows.map((r) => ({
    id: r.id,
    tool_id: r.tool_id,
    name: r.name,
    description: r.description,
    config: JSON.parse(r.config) as Record<string, unknown>,
    sort_order: r.sort_order,
    created_at: r.created_at,
  }));
}

// ── Wiki-link reconciliation (Phase E) ───────────────────────────────────────

const WIKILINK_RE = /\[\[([^\]]+)]]/g;

/** Extract distinct `[[Name]]` targets from a markdown blob. */
export function extractWikiLinkTargets(content_md: string): string[] {
  if (!content_md) return [];
  const out = new Set<string>();
  let m: RegExpExecArray | null;
  WIKILINK_RE.lastIndex = 0;
  while ((m = WIKILINK_RE.exec(content_md)) !== null) {
    const t = (m[1] ?? '').trim();
    if (t) out.add(t);
  }
  return [...out];
}

/**
 * Reconcile wiki-link relations from `from_entity_id` against the current
 * content_md. Resolves each `[[Name]]` to an entity by case-insensitive title
 * match and writes/removes `entity_relations` rows of kind `wiki_link`.
 *
 * Returns a summary `{ added, removed, unresolved }` for diagnostics.
 */
export async function reconcileWikiLinks(
  from_entity_id: string,
  content_md: string,
  /** Targets that are stored with their id. */
  ids: string[] = [],
): Promise<{ added: number; removed: number; unresolved: string[] }> {
  const db = getWorkspaceDB();
  const targets = extractWikiLinkTargets(content_md);

  // Resolve target names → ids in one query (case-insensitive, exclude self & deleted).
  const resolved = new Set<string>();
  const unresolved: string[] = [];
  if (targets.length > 0) {
    const rows = await db.select<{ id: string; name: string }[]>(
      `SELECT id, LOWER(title) AS name FROM base_entities
        WHERE deleted_at IS NULL AND LOWER(title) IN (${targets.map(() => 'LOWER(?)').join(', ')})`,
      targets,
    );
    const byName = new Map<string, string[]>();
    for (const r of rows) byName.set(r.name, [...(byName.get(r.name) ?? []), r.id]);
    for (const name of targets) {
      // SQLite's LOWER only changes A–Z.
      const found = byName.get(name.replace(/[A-Z]/g, (c) => c.toLowerCase())) ?? [];
      // Two entries with the same title: unclear, so no link.
      if (found.length === 1 && found[0] !== from_entity_id) resolved.add(found[0]!);
      else if (found.length !== 1) unresolved.push(name);
    }
  }
  if (ids.length > 0) {
    const live = await db.select<{ id: string }[]>(
      `SELECT id FROM base_entities WHERE deleted_at IS NULL AND id IN (SELECT value FROM json_each(?))`,
      [JSON.stringify(ids)],
    );
    for (const { id } of live) if (id !== from_entity_id) resolved.add(id);
  }

  // Existing wiki_link relations originating from this entity.
  const existingRows = await db.select<RelationRow[]>(
    `SELECT id, from_entity_id, to_entity_id, kind, metadata, created_at
       FROM entity_relations
       WHERE from_entity_id = ? AND kind = 'wiki_link'`,
    [from_entity_id],
  );
  const existingByTo = new Map<string, RelationRow>();
  for (const r of existingRows) existingByTo.set(r.to_entity_id, r);

  let added = 0;
  let removed = 0;

  // Remove relations whose target is no longer linked.
  for (const [toId, row] of existingByTo) {
    if (!resolved.has(toId)) {
      await removeRelation(row.id);
      removed += 1;
    }
  }

  // Add relations for newly-linked targets.
  for (const toId of resolved) {
    if (!existingByTo.has(toId)) {
      await addRelation(from_entity_id, toId, 'wiki_link');
      added += 1;
    }
  }

  return { added, removed, unresolved };
}

// ── Phase J: per-entity sync state for the detail-sheet badge ───────────────

export type EntitySyncState = 'synced' | 'dirty';

/**
 * Compute the sync state of an entity across its core row + aspects + outgoing
 * relations + any pending tombstone. Returns 'dirty' if any of those have a
 * pending push, otherwise 'synced'.
 *
 * Conflicted state is not yet persisted (tracked only via the in-memory
 * `sync:conflict` event stream); the Phase N merge UI will add a
 * `local_conflict` column and surface it here.
 */
export async function getEntitySyncState(id: string): Promise<EntitySyncState> {
  const db = getWorkspaceDB();
  const rows = await db.select<{ n: number }[]>(
    `SELECT
       (SELECT COUNT(*) FROM base_entities WHERE id = ? AND dirty = 1) +
       (SELECT COUNT(*) FROM entity_aspects WHERE entity_id = ? AND dirty = 1) +
       (SELECT COUNT(*) FROM entity_relations
          WHERE (from_entity_id = ? OR to_entity_id = ?) AND dirty = 1) +
       (SELECT COUNT(*) FROM sync_tombstones WHERE id = ? AND dirty = 1) AS n`,
    [id, id, id, id, id],
  );
  return (rows[0]?.n ?? 0) > 0 ? 'dirty' : 'synced';
}

// ── Trash ────────────────────────────────────────────────────────────────────

/**
 * Undo `softDeleteEntity`: the entry and the aspects that went with it. An
 * aspect that was removed before has another `deleted_at` and stays removed.
 */
export async function restoreEntity(id: string): Promise<void> {
  assertCanMutate();
  const rows = await getWorkspaceDB().select<{ deleted_at: string | null }[]>(
    `SELECT deleted_at FROM base_entities WHERE id = ?`,
    [id],
  );
  const deletedAt = rows[0]?.deleted_at;
  if (!deletedAt) return;
  const now = nowIso();
  await executeBatch([
    {
      sql: `UPDATE base_entities SET deleted_at = NULL, updated_at = ?, dirty = 1, edit_seq = edit_seq + 1 WHERE id = ?`,
      params: [now, id],
    },
    {
      sql: `UPDATE entity_aspects SET deleted_at = NULL, updated_at = ?, dirty = 1, edit_seq = edit_seq + 1
             WHERE entity_id = ? AND deleted_at = ?`,
      params: [now, id, deletedAt],
    },
  ]);
  const entity = await getEntity(id);
  if (entity) eventBus.emit('core:created', entity);
  notifyDirty();
}

/** Delete an entry that is in the trash for good, here and (by tombstone) everywhere. */
export async function purgeEntity(id: string): Promise<void> {
  assertCanMutate();
  const rows = await getWorkspaceDB().select<{ revision: number | null }[]>(
    `SELECT revision FROM base_entities WHERE id = ? AND deleted_at IS NOT NULL`,
    [id],
  );
  if (!rows[0]) return;
  const now = nowIso();
  const revision = rows[0].revision ?? 0;
  // The server removes the aspects and links of a deleted entry itself.
  await executeBatch([
    { sql: `DELETE FROM entity_relations WHERE from_entity_id = ? OR to_entity_id = ?`, params: [id, id] },
    { sql: `DELETE FROM entity_aspects WHERE entity_id = ?`, params: [id] },
    { sql: `DELETE FROM base_entities WHERE id = ?`, params: [id] },
    {
      sql: `INSERT INTO sync_tombstones (kind, id, revision, dirty, base_revision, deleted_at)
            VALUES ('core', ?, 0, 1, ?, ?)
            ON CONFLICT(kind, id) DO UPDATE SET dirty = 1, base_revision = excluded.base_revision, deleted_at = excluded.deleted_at`,
      params: [id, revision, now],
    },
  ]);
  notifyDirty();
}
