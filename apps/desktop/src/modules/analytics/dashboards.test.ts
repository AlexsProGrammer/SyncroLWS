import { beforeEach, describe, expect, it } from 'vitest';
import { getWorkspaceDB, loadProfileDB, loadWorkspaceDB } from '@/core/db';
import {
  deleteDataset,
  listDashboards,
  migrateLegacyDashboards,
  remapColumns,
  renameDataset,
  replaceRows,
  saveDashboard,
} from './dashboards';

beforeEach(async () => {
  await loadProfileDB(crypto.randomUUID());
  await loadWorkspaceDB(crypto.randomUUID());
});

async function dataset(id: string, name: string, cells: string[]): Promise<void> {
  const db = getWorkspaceDB();
  await db.execute(`INSERT INTO analytics_datasets (id, name, row_count, headers, created_at) VALUES (?, ?, ?, '["a"]', 'x')`, [id, name, cells.length]);
  for (const [i, c] of cells.entries()) {
    await db.execute(`INSERT INTO analytics_raw_records (dataset_id, row_index, cells) VALUES (?, ?, ?)`, [id, i, c]);
  }
}

const count = async (table: string): Promise<number> =>
  (await getWorkspaceDB().select<{ n: number }[]>(`SELECT COUNT(*) AS n FROM ${table}`, []))[0]!.n;

describe('dashboards', () => {
  it('are one entry per dataset and board, and follow a rename', async () => {
    await dataset('d1', 'sales', ['["1"]']);
    await Promise.all([saveDashboard('i1', 'd1', 'sales', { xCol: 0 }), saveDashboard('i1', 'd1', 'sales', { xCol: 0 })]);
    await renameDataset('d1', 'Sales 2026');
    const all = await listDashboards('i1');
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ datasetId: 'd1', name: 'Sales 2026', config: { xCol: 0 } });
  });

  it('turns settings of earlier versions into dashboards', async () => {
    await dataset('d1', 'sales', ['["1"]']);
    await getWorkspaceDB().execute(
      `INSERT INTO entity_aspects (id, entity_id, aspect_type, data, tool_instance_id, sort_order, created_at, updated_at)
       VALUES ('old', 'd1', 'analytics_config', '{"xCol":0}', 'i1', 0, 'x', 'x')`,
      [],
    );
    await migrateLegacyDashboards([{ id: 'd1', name: 'sales' }]);
    await migrateLegacyDashboards([{ id: 'd1', name: 'sales' }]);
    expect(await listDashboards('i1')).toMatchObject([{ datasetId: 'd1', name: 'sales', config: { xCol: 0 } }]);
  });

  it('delete the rows with the dataset', async () => {
    await dataset('d1', 'sales', ['["1"]']);
    await saveDashboard('i1', 'd1', 'sales', {});
    await deleteDataset('d1');
    expect(await listDashboards()).toEqual([]);
    expect(await count('analytics_raw_records')).toBe(0);
    expect(await count('analytics_datasets')).toBe(0);
  });

  it('take the rows of a new import and keep their name', async () => {
    await dataset('d1', 'sales', ['["old"]']);
    await dataset('tmp', 'sales_new', ['["1"]', '["2"]']);
    await replaceRows('d1', 'tmp');
    const rows = await getWorkspaceDB().select<{ name: string; row_count: number }[]>(`SELECT name, row_count FROM analytics_datasets`, []);
    expect(rows).toEqual([{ name: 'sales', row_count: 2 }]);
    expect(await count('analytics_raw_records')).toBe(2);
  });

  it('follow columns by name', () => {
    const config = { xCol: 0, ySeries: [{ colId: 1 }, { colId: 2 }] };
    expect(remapColumns(config, ['date', 'sum', 'gone'], ['sum', 'date'])).toEqual({ xCol: 1, ySeries: [{ colId: 0 }, { colId: null }] });
  });
});
