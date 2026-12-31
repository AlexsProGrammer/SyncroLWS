/** How much time was tracked on an entry, its subtasks or a whole project. */
import { getWorkspaceDB } from './db';
import { chainOf, loadTree } from './projects';

export interface TrackedLog {
  entityId: string;
  aspectId: string;
  title: string;
  start: string;
  /** 0 while it is running. */
  seconds: number;
  rateCents: number;
}

/**
 * The logs of each of `ids`: those on the entry itself or below it, and those a
 * timer or pomodoro made for one of these. Every log counts once per id.
 */
export async function trackedLogs(ids: readonly string[]): Promise<Map<string, TrackedLog[]>> {
  const db = getWorkspaceDB();
  const result = new Map<string, TrackedLog[]>(ids.map((id) => [id, []]));
  const logs = await db.select<(TrackedLog & { seconds: number | null })[]>(
    `SELECT a.entity_id AS entityId, a.id AS aspectId, b.title AS title,
            json_extract(a.data, '$.start') AS start, json_extract(a.data, '$.duration_seconds') AS seconds,
            COALESCE(json_extract(a.data, '$.hourly_rate_cents'), 0) AS rateCents
       FROM entity_aspects a JOIN base_entities b ON b.id = a.entity_id AND b.deleted_at IS NULL
      WHERE a.aspect_type = 'time_log' AND a.deleted_at IS NULL
      ORDER BY start DESC`,
  );
  if (logs.length === 0) return result;
  const refs = await db.select<{ f: string; t: string }[]>(
    `SELECT from_entity_id AS f, to_entity_id AS t FROM entity_relations
      WHERE kind = 'reference' AND json_extract(metadata, '$.source') = 'timer'`,
  );
  const sources = new Map<string, string[]>();
  for (const { f, t } of refs) sources.set(f, [...(sources.get(f) ?? []), t]);

  const tree = await loadTree();
  for (const log of logs) {
    const owners = new Set(
      [log.entityId, ...(sources.get(log.entityId) ?? [])].flatMap((id) => chainOf(tree, id)),
    );
    for (const id of owners) result.get(id)?.push({ ...log, seconds: log.seconds ?? 0 });
  }
  return result;
}

export async function trackedSeconds(ids: readonly string[]): Promise<Map<string, number>> {
  const logs = await trackedLogs(ids);
  return new Map([...logs].map(([id, list]) => [id, list.reduce((sum, l) => sum + l.seconds, 0)]));
}

export async function getTrackedTime(entityId: string): Promise<number> {
  return (await trackedSeconds([entityId])).get(entityId) ?? 0;
}
