import { describe, expect, it } from 'vitest';
import * as db from '@/core/db';
import { applyLocalPreprocessing, buildAggregationQuery, MAX_GROUPS } from './aggregationEngine';
import type { AxisConfig } from '../components/AxisConfigurator';

const config = {
  xCol: 0,
  ySeries: [{ colId: 1, agg: 'SUM', drawType: 'bar', fillHex: '#000', mode: 'numeric', mappingRules: {} }],
} as AxisConfig;

describe('analytics x-axis', () => {
  it('sorts numbers as numbers and counts what is cut off', async () => {
    await db.loadProfileDB(crypto.randomUUID());
    await db.loadWorkspaceDB(crypto.randomUUID());
    const raw = db.getWorkspaceDB();
    const add = (x: string) =>
      raw.execute(`INSERT INTO analytics_raw_records (dataset_id, row_index, cells) VALUES ('d', 0, ?)`, [
        JSON.stringify([x, '1']),
      ]);
    for (const x of ['10', '2', '-1', 'b', 'a']) await add(x);

    const query = buildAggregationQuery('d', config)!;
    const rows = await raw.select<{ x_val: string }[]>(query.sql, [...query.params]);
    expect(rows.map((r) => r.x_val)).toEqual(['-1', '2', '10', 'a', 'b']);
    expect(await raw.select(query.countSql, [...query.params])).toEqual([{ n: 5 }]);
    expect(query.limit).toBe(MAX_GROUPS);
  });

  it('sorts preprocessed keys as numbers', () => {
    const points = applyLocalPreprocessing(
      ['10', '2', '9'].map((x_val) => ({ x_val, y_raw_0: '1' })),
      config,
      [],
    );
    expect(points.map((p) => p.x)).toEqual(['2', '9', '10']);
  });
});
