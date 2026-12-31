import { beforeEach, describe, expect, it } from 'vitest';
import { getWorkspaceDB, loadProfileDB, loadWorkspaceDB } from '@/core/db';
import { createEntity } from '@/core/entityStore';
import { parseAmount } from '@/lib/money';
import { filterLogs, grouped, loadReport, periodRange, toCsv, totals } from './report';

const log = (start: string, end: string, extra: Record<string, unknown> = {}) =>
  createEntity({
    core: { title: '=1+1', tags: ['a', 'bucket:work'] },
    aspects: [
      {
        aspect_type: 'time_log',
        data: {
          start: new Date(start).toISOString(),
          end: new Date(end).toISOString(),
          duration_seconds: (new Date(end).getTime() - new Date(start).getTime()) / 1000,
          ...extra,
        },
      },
    ],
  });

describe('the monthly report', () => {
  beforeEach(async () => {
    await loadProfileDB(crypto.randomUUID());
    await loadWorkspaceDB(crypto.randomUUID());
  });

  it('matches a plain SQL sum, also across midnight and the clock change', async () => {
    await log('2026-02-28T23:00', '2026-03-01T01:00'); // February
    await log('2026-03-01T00:00', '2026-03-01T01:00');
    await log('2026-03-28T23:00', '2026-03-29T04:00', { billable: true, hourly_rate_cents: 6000 }); // one hour is missing
    await log('2026-03-31T23:30', '2026-04-01T00:30'); // March, ends in April
    await log('2026-04-01T00:00', '2026-04-01T02:00');

    const { from, to } = periodRange('this-month', new Date('2026-03-15T12:00'));
    expect([from, to]).toEqual(['2026-03-01', '2026-03-31']);
    const logs = await loadReport(from, to);
    const [row] = await getWorkspaceDB().select<{ s: number }[]>(
      `SELECT SUM(json_extract(data, '$.duration_seconds')) AS s FROM entity_aspects
        WHERE aspect_type = 'time_log' AND strftime('%Y-%m', json_extract(data, '$.start'), 'localtime') = '2026-03'`,
    );
    expect(totals(logs)).toMatchObject({ seconds: Number(row!.s), count: 3, cents: 4 * 6000 });
    expect(Number(row!.s)).toBe(6 * 3600);
    expect(grouped(logs, 'month')).toEqual([{ key: '2026-03', seconds: 6 * 3600, billableSeconds: 4 * 3600 }]);
    expect(filterLogs(logs, { from, to, billable: true, tag: 'a' })).toHaveLength(1);
    expect(filterLogs(logs, { from, to, project: 'x' })).toHaveLength(0);

    const csv = toCsv(logs.slice(0, 1), {
      headers: ['h'],
      date: () => 'd',
      time: () => 't',
      number: (n) => String(n).replace('.', ','),
      yes: 'ja',
      no: 'nein',
    });
    expect(csv.split('\n')[1]).toBe(`"d";"t";"t";1;"'=1+1";"";"a";"nein";;0`);
  });
});

describe('amounts as typed', () => {
  it('reads commas and points', () => {
    expect(['75', '75,5', '1.250,00', '1,250.50', 'x', '-1'].map(parseAmount)).toEqual([7500, 7550, 125000, 125050, null, null]);
  });
});
