import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as db from '@/core/db';
import * as store from '@/core/entityStore';
import * as tools from '@/core/toolInstances';
import { createProject } from '@/core/projects';
import { getTrackedTime } from '@/core/tracking';
import { getCalendarSources } from '@/registry/capabilities';
import { CalendarView } from './CalendarView';
import { isPast, logTime, planTask, unplannedTasks } from './planning';

beforeEach(async () => {
  await db.loadProfileDB(crypto.randomUUID());
  await db.loadWorkspaceDB(crypto.randomUUID());
});
afterEach(cleanup);

const task = async (title: string, parent_id: string | null = null) =>
  (await store.createEntity({ core: { title, parent_id }, aspects: [{ aspect_type: 'task', data: { column_id: 'todo' } }] })).core.id;

const source = () => getCalendarSources().find((s) => s.id === 'tasks')!;
const range = [new Date(2027, 0, 1), new Date(2027, 1, 1)] as const;

describe('time blocks', () => {
  it('plans a task on Tuesday 14:00, moves it to 15:00 and ticks it off', async () => {
    const id = await task('Write');
    await planTask(id, new Date(2027, 0, 5, 14), false);
    expect(await unplannedTasks()).toEqual([]);

    await source().move!(id, new Date(2027, 0, 5, 15), new Date(2027, 0, 5, 16), false);
    let [item] = await source().list(...range);
    expect(item!.start).toBe(new Date(2027, 0, 5, 15).toISOString());

    await item!.toggle!();
    [item] = await source().list(...range);
    expect(item!.done).toBe(true);
    const entity = (await store.getEntity(id))!;
    expect(entity.aspects.map((a) => a.aspect_type).sort()).toEqual(['calendar_event', 'task']);
    expect(entity.aspects.find((a) => a.aspect_type === 'task')!.data['status']).toBe('done');
  });

  it('logs the time of a past block on the task', async () => {
    const project = await createProject('P');
    const id = await task('Write', project);
    const start = new Date(2026, 0, 5, 14);
    const end = new Date(2026, 0, 5, 15);
    expect(isPast({ id, entityId: id, aspectType: 'task', title: 'Write', start: start.toISOString(), end: end.toISOString(), allDay: false })).toBe(true);
    await logTime({ entityId: id, title: 'Write', start, end });
    expect(await getTrackedTime(id)).toBe(3600);
    expect(await getTrackedTime(project)).toBe(3600);
  });
});

describe('shown sources', () => {
  it('shows events and tasks at first and remembers the choice per calendar', async () => {
    const calendar = await tools.createToolInstance({ toolId: 'calendar', name: 'C' });
    const view = render(<CalendarView toolInstanceId={calendar} />);
    const box = (label: string) => view.getByRole('checkbox', { name: label }) as HTMLInputElement;
    await waitFor(() => expect(box('Tasks').checked).toBe(true));
    expect(box('Events').checked).toBe(true);
    expect(box('Time logs').checked).toBe(false);
    fireEvent.click(box('Time logs'));
    await waitFor(async () =>
      expect((await tools.getToolConfig(calendar))['sources']).toEqual({ 'time-logs': true }),
    );
  });
});
