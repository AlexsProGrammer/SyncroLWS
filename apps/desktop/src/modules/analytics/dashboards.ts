/**
 * Datasets live in local tables only. A dashboard is a normal entry that holds
 * the chart settings, so it syncs; the rows it was drawn from do not.
 */
import { executeBatch, getWorkspaceDB } from '@/core/db';
import { createEntity, listByAspect, softDeleteEntity, updateAspect, updateCore } from '@/core/entityStore';

export interface Dashboard {
  entityId: string;
  aspectId: string;
  datasetId: string;
  name: string;
  config: Record<string, unknown>;
}

export async function listDashboards(toolInstanceId?: string): Promise<Dashboard[]> {
  const rows = await listByAspect('analytics_config', toolInstanceId ? { tool_instance_id: toolInstanceId } : {});
  return rows.flatMap(({ core, aspect }) => {
    const { dataset_id, dataset_name, ...config } = aspect.data as Record<string, unknown>;
    if (typeof dataset_id !== 'string') return [];
    const name = core.title || (typeof dataset_name === 'string' ? dataset_name : '');
    return [{ entityId: core.id, aspectId: aspect.id, datasetId: dataset_id, name, config }];
  });
}

/** One save at a time, so that two quick ones do not create two dashboards. */
let queue: Promise<unknown> = Promise.resolve();

export function saveDashboard(
  toolInstanceId: string,
  datasetId: string,
  name: string,
  config: object,
): Promise<void> {
  const next = queue.then(async () => {
    const data = { ...config, dataset_id: datasetId, dataset_name: name };
    const found = (await listDashboards(toolInstanceId)).find((d) => d.datasetId === datasetId);
    if (found) await updateAspect(found.aspectId, { data });
    else {
      await createEntity({
        core: { title: name, icon: 'bar-chart' },
        aspects: [{ aspect_type: 'analytics_config', data, tool_instance_id: toolInstanceId }],
      });
    }
  });
  queue = next.catch(() => undefined);
  return next;
}

/**
 * Settings saved by earlier versions are rows without an entry, keyed by the
 * dataset. Only the device that holds the dataset knows its name, so only it
 * turns them into dashboards.
 */
export async function migrateLegacyDashboards(datasets: { id: string; name: string }[]): Promise<void> {
  const db = getWorkspaceDB();
  for (const dataset of datasets) {
    const rows = await db.select<{ id: string; data: string; tool_instance_id: string | null }[]>(
      `SELECT id, data, tool_instance_id FROM entity_aspects
        WHERE entity_id = ? AND aspect_type = 'analytics_config' AND deleted_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM base_entities WHERE id = ?)`,
      [dataset.id, dataset.id],
    );
    for (const row of rows) {
      if (row.tool_instance_id) {
        await saveDashboard(row.tool_instance_id, dataset.id, dataset.name, JSON.parse(row.data) as object);
      }
      const now = new Date().toISOString();
      await db.execute(
        `UPDATE entity_aspects SET deleted_at = ?, updated_at = ?, dirty = 1, edit_seq = edit_seq + 1 WHERE id = ?`,
        [now, now, row.id],
      );
    }
  }
}

export async function renameDataset(datasetId: string, name: string): Promise<void> {
  await getWorkspaceDB().execute(`UPDATE analytics_datasets SET name = ? WHERE id = ?`, [name, datasetId]);
  for (const d of await listDashboards()) {
    if (d.datasetId !== datasetId) continue;
    await updateCore(d.entityId, { title: name });
    await updateAspect(d.aspectId, { data: { dataset_name: name } });
  }
}

/** Removes the imported rows from this device and the dashboards of the dataset. */
export async function deleteDataset(datasetId: string): Promise<void> {
  const dashboards = (await listDashboards()).filter((d) => d.datasetId === datasetId);
  await executeBatch([
    { sql: `DELETE FROM analytics_raw_records WHERE dataset_id = ?`, params: [datasetId] },
    { sql: `DELETE FROM analytics_datasets WHERE id = ?`, params: [datasetId] },
  ]);
  for (const d of dashboards) await softDeleteEntity(d.entityId);
}

/** Put the rows of a second import in place of the dataset's own, keeping its name. */
export async function replaceRows(datasetId: string, importedId: string): Promise<void> {
  await executeBatch([
    { sql: `DELETE FROM analytics_raw_records WHERE dataset_id = ?`, params: [datasetId] },
    { sql: `UPDATE analytics_raw_records SET dataset_id = ? WHERE dataset_id = ?`, params: [datasetId, importedId] },
    {
      sql: `UPDATE analytics_datasets
               SET row_count = (SELECT row_count FROM analytics_datasets WHERE id = ?),
                   headers = (SELECT headers FROM analytics_datasets WHERE id = ?)
             WHERE id = ?`,
      params: [importedId, importedId, datasetId],
    },
    { sql: `DELETE FROM analytics_datasets WHERE id = ?`, params: [importedId] },
  ]);
}

/** Columns are stored by position; follow them by name when a new file orders them differently. */
export function remapColumns<C extends { xCol: number | null; ySeries: { colId: number | null }[] }>(
  config: C,
  before: string[],
  after: string[],
): C {
  const move = (col: number | null): number | null => {
    if (col === null) return null;
    const found = after.indexOf(before[col] ?? '');
    return found < 0 ? null : found;
  };
  return { ...config, xCol: move(config.xCol), ySeries: config.ySeries.map((s) => ({ ...s, colId: move(s.colId) })) };
}
