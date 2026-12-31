import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as db from '@/core/db';
import * as store from '@/core/entityStore';
import { registerCapabilities, unregisterCapabilities, getTodayItems, getMetrics } from '@/registry/capabilities';
import { localDateKey } from '@/lib/date';
import { TodayView } from './TodayView';

beforeEach(async () => {
  await db.loadProfileDB(crypto.randomUUID());
  await db.loadWorkspaceDB(crypto.randomUUID());
});
afterEach(() => {
  cleanup();
  unregisterCapabilities('broken');
  vi.restoreAllMocks();
});

const due = () => new Date().toISOString();

describe('Today', () => {
  it('shows due tasks, ticks them off, starts a timer and adds from the top', async () => {
    await store.createEntity({ core: { title: 'Pay bill' }, aspects: [{ aspect_type: 'task', data: { due_date: due(), column_id: 'todo' } }] });
    const view = render(<TodayView />);
    await waitFor(() => view.getByRole('button', { name: 'Pay bill' }));
    fireEvent.click(view.getByRole('button', { name: 'Start timer: Pay bill' }));
    await waitFor(() => view.getByRole('region', { name: 'Running timer' }));
    fireEvent.click(view.getByRole('checkbox', { name: 'Done: Pay bill' }));
    await waitFor(() => expect(view.queryByRole('region', { name: 'Due today' })).toBeNull());

    fireEvent.change(view.getByLabelText('Quick input'), { target: { value: 'New thing' } });
    fireEvent.click(view.getByRole('button', { name: 'Add' }));
    await waitFor(async () =>
      expect((await store.listByAspect('task')).map((r) => r.core.title)).toContain('New thing'),
    );
  });

  it('keeps the other sections when one tool fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    registerCapabilities('broken', { todayItems: async () => Promise.reject(new Error('broken tool')) });
    const view = render(<TodayView />);
    await waitFor(() => view.getByRole('region', { name: 'Hours today' }));
  });

  it('loads in time with 5,000 entries', async () => {
    const now = due();
    const handle = db.getWorkspaceDB();
    await handle.execute(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 5000)
       INSERT INTO base_entities (id, title, created_at, updated_at) SELECT 'e' || i, 'Entry ' || i, ?, ? FROM n`,
      [now, now],
    );
    await handle.execute(
      `INSERT INTO entity_aspects (id, entity_id, aspect_type, data, created_at, updated_at)
       SELECT 'a' || id, id,
              CASE CAST(substr(id, 2) AS INTEGER) % 5 WHEN 0 THEN 'note' WHEN 1 THEN 'task' WHEN 2 THEN 'calendar_event' WHEN 3 THEN 'time_log' ELSE 'habit' END,
              '{"start":"2026-01-01T10:00:00.000Z","end":"2026-01-01T11:00:00.000Z","due_date":"2099-01-01"}', ?, ?
         FROM base_entities`,
      [now, now],
    );
    const start = performance.now();
    await getTodayItems(localDateKey(new Date()));
    const ms = performance.now() - start;
    process.stdout.write(`today with 5,000 entries: ${ms.toFixed(0)} ms\n`);
    expect(ms).toBeLessThan(2000);
  });
});

describe('app data for analytics', () => {
  it('offers the metrics of the tools', async () => {
    expect(getMetrics().map((m) => m.id).sort()).toEqual(['finished-tasks', 'habit-rate', 'hours-per-project']);
    for (const metric of getMetrics()) expect(await metric.list()).toEqual([]);
  });
});
