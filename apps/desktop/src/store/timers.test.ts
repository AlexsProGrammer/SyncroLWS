import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

async function open(profile = crypto.randomUUID(), workspace = crypto.randomUUID()) {
  vi.resetModules();
  const db = await import('@/core/db');
  await db.loadProfileDB(profile);
  await db.loadWorkspaceDB(workspace);
  return {
    profile,
    workspace,
    db,
    store: await import('@/core/entityStore'),
    tools: await import('@/core/toolInstances'),
    timer: (await import('@/store/timerStore')).useTimerStore,
    pomodoro: (await import('@/store/pomodoroStore')).usePomodoroStore,
    repairs: await import('@/core/repairs'),
  };
}
type App = Awaited<ReturnType<typeof open>>;

const logs = (app: App) => app.store.listByAspect('time_log');
const data = (row: { aspect: { data: Record<string, unknown> } }) => row.aspect.data;

let app: App;
beforeEach(async () => {
  vi.useFakeTimers({ now: new Date('2026-07-06T10:00:00'), toFake: ['Date'] });
  app = await open();
});
afterEach(() => vi.useRealTimers());

const later = (minutes: number) => vi.setSystemTime(Date.now() + minutes * 60_000);

describe('timer', () => {
  it('survives a restart and gives one correct entry', async () => {
    await app.timer.getState().start({ title: 'Write report' });
    later(30);
    app = await open(app.profile, app.workspace);
    await app.timer.getState().load();
    expect(app.timer.getState().running?.title).toBe('Write report');
    later(15);
    await app.timer.getState().stop();

    const all = await logs(app);
    expect(all).toHaveLength(1);
    expect(data(all[0]!)).toMatchObject({ duration_seconds: 45 * 60 });
    // Visible in the time tracker: it belongs to an instance.
    const [tracker] = await app.tools.listToolRows('time-tracker');
    expect(all[0]!.aspect.tool_instance_id).toBe(tracker!.id);
  });

  it('stops the first when a second starts', async () => {
    await app.timer.getState().start({ title: 'one' });
    later(5);
    await app.timer.getState().start({ title: 'two' });
    const all = await logs(app);
    expect(all.filter((l) => data(l)['end'] === null)).toHaveLength(1);
    expect(data(all[0]!)).toMatchObject({ duration_seconds: 300 });
    expect(app.timer.getState().running?.title).toBe('two');
  });

  it('can be stopped from another workspace', async () => {
    await app.timer.getState().start({ title: 'far away' });
    await app.db.loadWorkspaceDB(crypto.randomUUID());
    await app.timer.getState().load();
    expect(app.timer.getState().running?.title).toBe('far away');
    later(10);
    await app.timer.getState().stop();
    expect(await logs(app)).toEqual([]);
    await app.db.loadWorkspaceDB(app.workspace);
    expect(data((await logs(app))[0]!)).toMatchObject({ duration_seconds: 600 });
  });

  it('adds the log to an existing entry, and discarding keeps the entry', async () => {
    const note = await app.store.createEntity({
      core: { title: 'Note' },
      aspects: [{ aspect_type: 'note' }],
    });
    await app.timer.getState().start({ sourceId: note.core.id });
    expect((await logs(app))[0]!.core.id).toBe(note.core.id);
    await app.timer.getState().discard();
    expect(await logs(app)).toEqual([]);
    expect((await app.store.getEntity(note.core.id))?.aspects.map((a) => a.aspect_type)).toEqual(['note']);
  });

  it('offers several old open logs instead of inventing an end', async () => {
    for (const title of ['a', 'b']) {
      await app.store.createEntity({
        core: { title },
        aspects: [{ aspect_type: 'time_log', data: { start: '2026-01-01T10:00:00.000Z' } }],
      });
    }
    await app.timer.getState().load();
    expect(app.timer.getState().running).toBeNull();
    const [first, second] = app.timer.getState().stale;
    await app.store.softDeleteEntity(first!.core.id);
    await app.timer.getState().load();
    // The other one stays on offer and does not start running.
    expect(app.timer.getState().running).toBeNull();
    expect(app.timer.getState().stale.map((l) => l.core.id)).toEqual([second!.core.id]);
  });
});

describe('pomodoro', () => {
  const finish = () => app.pomodoro.getState().tick();

  it('logs a focus phase that ended while the app was closed, onto the time tracker', async () => {
    await app.pomodoro.getState().setConfig({ focusMinutes: 50 });
    await app.pomodoro.getState().start('focus');
    later(180);
    app = await open(app.profile, app.workspace);
    await app.pomodoro.getState().load();

    const [log] = await logs(app);
    expect(data(log!)).toMatchObject({ duration_seconds: 3000 });
    const [tracker] = await app.tools.listToolRows('time-tracker');
    expect(log!.aspect.tool_instance_id).toBe(tracker!.id);
    expect(app.pomodoro.getState().config.focusMinutes).toBe(50);
    expect(app.pomodoro.getState().phase).toBe('idle');
  });

  it('goes on with the break when it ends on time', async () => {
    await app.pomodoro.getState().start('focus');
    later(25);
    await finish();
    await finish();
    expect(await logs(app)).toHaveLength(1);
    expect(app.pomodoro.getState().phase).toBe('short_break');
  });
});

describe('repair of time logs no list shows', () => {
  const start = '2026-07-01T08:00:00.000Z';
  const end = '2026-07-01T09:00:00.000Z';

  it('moves them to the first time tracker, once', async () => {
    const pomodoro = await app.tools.createToolInstance({ toolId: 'pomodoro', name: 'P' });
    const tracker = await app.tools.createToolInstance({ toolId: 'time-tracker', name: 'T' });
    for (const tool_instance_id of [pomodoro, null]) {
      await app.store.createEntity({
        core: { title: 'x' },
        aspects: [{ aspect_type: 'time_log', data: { start, end }, tool_instance_id }],
      });
    }
    await app.repairs.runRepairs();
    expect((await logs(app)).map((l) => l.aspect.tool_instance_id)).toEqual([tracker, tracker]);

    await app.db.getWorkspaceDB().execute('UPDATE entity_aspects SET dirty = 0');
    await app.repairs.runRepairs();
    expect(await app.db.getWorkspaceDB().select('SELECT id FROM entity_aspects WHERE dirty = 1')).toEqual([]);
  });
});

describe('listing many time logs', () => {
  it('has the newest on top, and the report total matches the SQL sum', async () => {
    const tracker = await app.tools.createToolInstance({ toolId: 'time-tracker', name: 'T' });
    for (let i = 0; i < 500; i++) {
      await app.store.createEntity({
        core: { title: `log ${i}` },
        aspects: [
          {
            aspect_type: 'time_log',
            data: { start: new Date(Date.UTC(2026, 6, 1, 0, i)).toISOString(), end: '2026-07-02T00:00:00.000Z', duration_seconds: i },
            tool_instance_id: tracker,
          },
        ],
      });
    }
    const newest = await app.store.listByAspect('time_log', {
      tool_instance_id: tracker,
      orderBy: { field: 'start', direction: 'desc' },
      limit: 51,
    });
    expect(newest[0]!.core.title).toBe('log 499');

    const from = '2026-07-01T00:00:00.000Z';
    const period = await app.store.listByAspect('time_log', { tool_instance_id: tracker, from });
    const [sum] = await app.db
      .getWorkspaceDB()
      .select<{ n: number }[]>(
        `SELECT SUM(json_extract(data, '$.duration_seconds')) AS n FROM entity_aspects WHERE aspect_type = 'time_log'`,
      );
    expect(period.reduce((s, r) => s + (data(r)['duration_seconds'] as number), 0)).toBe(sum!.n);
  });
});

describe('repair of weekly habits', () => {
  it('moves daily keys to their week', async () => {
    const habit = await app.store.createEntity({
      core: { title: 'gym' },
      aspects: [{ aspect_type: 'habit', data: { frequency: 'weekly', completions: { '2026-07-08': 1 } } }],
    });
    await app.repairs.runRepairs();
    const stored = await app.store.getEntity(habit.core.id);
    expect(stored!.aspects[0]!.data['completions']).toEqual({ '2026-07-06': 1 });
  });
});
