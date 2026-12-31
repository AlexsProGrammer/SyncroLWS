/**
 * Projects. An entry belongs to one project through `parent_id`; subtasks hang
 * below their task, so the project of an entry is found by going up the chain.
 */
import { t } from '@/i18n';
import { getCurrentWorkspaceId, getProfileSetting, getWorkspaceDB, setProfileSetting, type WorkspaceHandle } from './db';
import {
  createEntity,
  getEntities,
  getEntity,
  softDeleteEntity,
  updateAspect,
  updateCore,
} from './entityStore';
import { assertCanMutate } from './permissions';
import type { AspectType, HybridEntity } from '@syncrohws/shared-types';

export interface TreeNode {
  parent: string | null;
  isProject: boolean;
}

const IS_PROJECT = `EXISTS (SELECT 1 FROM entity_aspects a
  WHERE a.entity_id = b.id AND a.aspect_type = 'project' AND a.deleted_at IS NULL)`;

/** Every live entry with its parent, for walking many chains at once. */
export async function loadTree(ws?: WorkspaceHandle): Promise<Map<string, TreeNode>> {
  const rows = await (ws?.db ?? getWorkspaceDB()).select<{ id: string; parent_id: string | null; p: number }[]>(
    `SELECT b.id AS id, b.parent_id AS parent_id, ${IS_PROJECT} AS p
       FROM base_entities b WHERE b.deleted_at IS NULL`,
  );
  return new Map(rows.map((r) => [r.id, { parent: r.parent_id, isProject: !!r.p }]));
}

/** The entry and everything above it. Stops at a circle. */
export function chainOf(tree: Map<string, TreeNode>, id: string): string[] {
  const chain: string[] = [];
  const seen = new Set<string>();
  for (let at: string | null = id; at && !seen.has(at) && tree.has(at); at = tree.get(at)!.parent) {
    seen.add(at);
    chain.push(at);
  }
  return chain;
}

export const projectIn = (tree: Map<string, TreeNode>, id: string): string | null =>
  chainOf(tree, id)
    .slice(1)
    .find((x) => tree.get(x)!.isProject) ?? null;

/** The nearest project above the entry. */
export async function getProjectOf(entityId: string, ws?: WorkspaceHandle): Promise<string | null> {
  const db = ws?.db ?? getWorkspaceDB();
  const seen = new Set([entityId]);
  const read = async (id: string) =>
    (
      await db.select<{ parent_id: string | null; p: number }[]>(
        `SELECT b.parent_id AS parent_id, ${IS_PROJECT} AS p
           FROM base_entities b WHERE b.id = ? AND b.deleted_at IS NULL`,
        [id],
      )
    )[0];
  let next = (await read(entityId))?.parent_id ?? null;
  while (next && !seen.has(next)) {
    seen.add(next);
    const row = await read(next);
    if (!row) return null;
    if (row.p) return next;
    next = row.parent_id;
  }
  return null;
}

/** Ids of everything below `rootId`. `UNION` ends a circle. */
export async function descendantIds(rootId: string): Promise<string[]> {
  const rows = await getWorkspaceDB().select<{ id: string }[]>(
    `WITH RECURSIVE tree(id) AS (
       SELECT id FROM base_entities WHERE parent_id = ? AND deleted_at IS NULL
       UNION
       SELECT b.id FROM base_entities b JOIN tree t ON b.parent_id = t.id WHERE b.deleted_at IS NULL)
     SELECT id FROM tree WHERE id <> ?`,
    [rootId, rootId],
  );
  return rows.map((r) => r.id);
}

export async function listProjectEntries(projectId: string, type?: AspectType): Promise<HybridEntity[]> {
  const entries = await getEntities(await descendantIds(projectId));
  return type ? entries.filter((e) => e.aspects.some((a) => a.aspect_type === type)) : entries;
}

/** The hourly rate a project sets for its time logs, in cents. 0 if it has none. */
export async function projectRate(projectId: string | null | undefined, ws?: WorkspaceHandle): Promise<number> {
  if (!projectId) return 0;
  const [row] = await (ws?.db ?? getWorkspaceDB()).select<{ rate: number | null }[]>(
    `SELECT json_extract(data, '$.hourly_rate_cents') AS rate FROM entity_aspects
      WHERE entity_id = ? AND aspect_type = 'project' AND deleted_at IS NULL LIMIT 1`,
    [projectId],
  );
  return Number(row?.rate) || 0;
}

export interface ProjectRef {
  id: string;
  title: string;
  /** Left out of selection lists. */
  archived?: boolean;
}

export async function listProjects(ws?: WorkspaceHandle): Promise<ProjectRef[]> {
  const found = await (ws?.db ?? getWorkspaceDB()).select<{ id: string; title: string; archived: number }[]>(
    `SELECT b.id AS id, b.title AS title,
            EXISTS (SELECT 1 FROM entity_aspects a WHERE a.entity_id = b.id AND a.aspect_type = 'project'
                     AND a.deleted_at IS NULL AND json_extract(a.data, '$.status') = 'archived') AS archived
       FROM base_entities b
      WHERE b.deleted_at IS NULL AND ${IS_PROJECT}`,
  );
  const rows = found.map((p): ProjectRef => ({ id: p.id, title: p.title, ...(p.archived ? { archived: true } : {}) }));
  return rows.sort((a, b) => a.title.localeCompare(b.title));
}

export async function findProjectByName(name: string, ws?: WorkspaceHandle): Promise<ProjectRef | null> {
  const wanted = name.trim().toLocaleLowerCase();
  if (!wanted) return null;
  return (await listProjects(ws)).find((p) => p.title.trim().toLocaleLowerCase() === wanted) ?? null;
}

/** Time logs that a timer or pomodoro made for one of these entries. */
async function logsFor(ids: string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const rows = await getWorkspaceDB().select<{ id: string }[]>(
    `SELECT from_entity_id AS id FROM entity_relations
      WHERE kind = 'reference' AND json_extract(metadata, '$.source') = 'timer'
        AND to_entity_id IN (SELECT value FROM json_each(?))`,
    [JSON.stringify(ids)],
  );
  return rows.map((r) => r.id);
}

/** Old reports still read the name of the project from the log itself. */
async function writeProjectName(entity: HybridEntity, name: string): Promise<void> {
  for (const aspect of entity.aspects) {
    if (aspect.aspect_type === 'time_log') await updateAspect(aspect.id, { data: { project: name } });
  }
}

/**
 * Put an entry into a project, or take it out. Time already tracked on it (and
 * on its subtasks) moves along, so that reports and share links stay right.
 */
export async function setProject(entityId: string, projectId: string | null): Promise<void> {
  assertCanMutate();
  const tree = await loadTree();
  if (projectId) {
    if (!tree.get(projectId)?.isProject) throw new Error(t('That entry is not a project.'));
    if (chainOf(tree, projectId).includes(entityId)) {
      throw new Error(t('A project cannot be put inside itself.'));
    }
  }
  const node = tree.get(entityId);
  if (!node) return;
  // Without a project, a subtask stays below its task.
  if (!projectId && node.parent && !tree.get(node.parent)?.isProject) return;

  const below = [entityId, ...(await descendantIds(entityId))];
  const logs = (await logsFor(below)).filter((id) => !below.includes(id));
  const name = projectId ? ((await getEntity(projectId))?.core.title ?? '') : '';
  for (const entity of await getEntities([entityId, ...logs])) {
    if (entity.core.parent_id !== projectId) await updateCore(entity.core.id, { parent_id: projectId });
    await writeProjectName(entity, name);
  }
}

export async function countProjectEntries(projectId: string): Promise<number> {
  return (await descendantIds(projectId)).length;
}

/** Delete a project. Its entries stay without a project, or go with it. */
export async function deleteProject(projectId: string, withEntries: boolean): Promise<void> {
  assertCanMutate();
  const below = await getEntities(await descendantIds(projectId));
  for (const { core } of below) {
    if (withEntries) await softDeleteEntity(core.id);
    else if (core.parent_id === projectId) await updateCore(core.id, { parent_id: null });
  }
  await softDeleteEntity(projectId);
}

export async function createProject(title: string): Promise<string> {
  const { core } = await createEntity({
    core: { title, icon: 'project', color: '#6366f1' },
    aspects: [{ aspect_type: 'project', data: {} }],
  });
  return core.id;
}

// ── Time logs that only name their project ───────────────────────────────────

export interface UnlinkedName {
  name: string;
  entityIds: string[];
  /** A project with that name, if there is one. */
  match: ProjectRef | null;
}

const ignoredKey = () => `ignored_log_projects:${getCurrentWorkspaceId()}`;

async function ignoredNames(): Promise<string[]> {
  return JSON.parse((await getProfileSetting(ignoredKey())) || '[]') as string[];
}

/** Leave the logs with this name as they are, and do not ask again. */
export async function ignoreProjectName(name: string): Promise<void> {
  const next = [...new Set([...(await ignoredNames()), name.toLocaleLowerCase()])];
  await setProfileSetting(ignoredKey(), JSON.stringify(next));
}

export async function unlinkedProjectNames(): Promise<UnlinkedName[]> {
  const rows = await getWorkspaceDB().select<{ id: string; name: string }[]>(
    `SELECT b.id AS id, TRIM(json_extract(a.data, '$.project')) AS name
       FROM entity_aspects a JOIN base_entities b ON b.id = a.entity_id AND b.deleted_at IS NULL
      WHERE a.aspect_type = 'time_log' AND a.deleted_at IS NULL AND b.parent_id IS NULL
        AND TRIM(IFNULL(json_extract(a.data, '$.project'), '')) <> ''`,
  );
  const ignored = new Set(await ignoredNames());
  const projects = await listProjects();
  const byName = new Map<string, UnlinkedName>();
  for (const { id, name } of rows) {
    const key = name.toLocaleLowerCase();
    if (ignored.has(key)) continue;
    const entry = byName.get(key) ?? {
      name,
      entityIds: [],
      match: projects.find((p) => p.title.trim().toLocaleLowerCase() === key) ?? null,
    };
    entry.entityIds.push(id);
    byName.set(key, entry);
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export async function linkLogs(entityIds: string[], projectId: string): Promise<void> {
  for (const id of entityIds) await setProject(id, projectId);
}
