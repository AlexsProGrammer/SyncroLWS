import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as db from '@/core/db';
import * as store from '@/core/entityStore';
import { createProject, setProject } from '@/core/projects';
import { getTrackedTime } from '@/core/tracking';
import { useTimerStore } from '@/store/timerStore';
import { usePomodoroStore } from '@/store/pomodoroStore';

const later = (minutes: number) => vi.setSystemTime(Date.now() + minutes * 60_000);
const sessions = async () => (await store.listByAspect('pomodoro_session')).map((r) => r.aspect.data['phase']);

let project: string;
let task: string;

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date('2026-07-06T10:00:00'), toFake: ['Date'] });
  await db.loadProfileDB(crypto.randomUUID());
  await db.loadWorkspaceDB(crypto.randomUUID());
  await usePomodoroStore.getState().load();
  project = await createProject('P');
  task = (await store.createEntity({ core: { title: 'Task' }, aspects: [{ aspect_type: 'task' }] })).core.id;
  await setProject(task, project);
});
afterEach(async () => {
  await usePomodoroStore.getState().stop();
  await useTimerStore.getState().discard();
  vi.useRealTimers();
});

describe('time on a task', () => {
  it('adds up a timer and a pomodoro on the task and in the project', async () => {
    await useTimerStore.getState().start({ sourceId: task });
    later(10);
    await useTimerStore.getState().stop();

    usePomodoroStore.getState().setTask(task);
    await usePomodoroStore.getState().start('focus');
    later(25);
    await usePomodoroStore.getState().tick();

    expect(await getTrackedTime(task)).toBe(35 * 60);
    expect(await getTrackedTime(project)).toBe(35 * 60);
    expect((await store.listByAspect('time_log')).map((r) => r.core.title)).toEqual(['Task', 'Task']);
  });

  it('keeps the finished part of a stopped or skipped session', async () => {
    usePomodoroStore.getState().setTask(task);
    await usePomodoroStore.getState().start('focus');
    later(7);
    await usePomodoroStore.getState().stop();
    expect(await getTrackedTime(task)).toBe(7 * 60);

    await usePomodoroStore.getState().start('focus');
    later(3);
    await usePomodoroStore.getState().skip();
    expect(await getTrackedTime(task)).toBe(10 * 60);
    // An aborted session is no finished pomodoro.
    expect(await sessions()).toEqual([]);
  });

  it('does not count pauses', async () => {
    usePomodoroStore.getState().setTask(task);
    await usePomodoroStore.getState().start('focus');
    later(10);
    await usePomodoroStore.getState().pause();
    later(60);
    await usePomodoroStore.getState().tick();
    expect(usePomodoroStore.getState().phase).toBe('focus');
    await usePomodoroStore.getState().resume();
    later(15);
    await usePomodoroStore.getState().tick();
    expect(await getTrackedTime(task)).toBe(25 * 60);
  });

  it('waits for the next phase if it should not start by itself', async () => {
    await usePomodoroStore.getState().setConfig({ autoStart: false });
    await usePomodoroStore.getState().start('focus');
    later(25);
    await usePomodoroStore.getState().tick();
    expect(usePomodoroStore.getState()).toMatchObject({ phase: 'idle', next: 'short_break', interval: 2 });
    await usePomodoroStore.getState().setConfig({ autoStart: true });
  });

  it('does not save breaks as entries', async () => {
    await usePomodoroStore.getState().start('focus');
    later(25);
    await usePomodoroStore.getState().tick();
    later(5);
    await usePomodoroStore.getState().tick();
    expect(await sessions()).toEqual(['focus']);
  });

  it('finds the old break entries, for deleting them', async () => {
    const old = await store.createEntity({
      core: { title: 'Short Break session' },
      aspects: [{ aspect_type: 'pomodoro_session', data: { phase: 'short_break' } }],
    });
    await store.createEntity({ core: { title: 'f' }, aspects: [{ aspect_type: 'pomodoro_session', data: { phase: 'focus' } }] });
    expect(await store.findBreakEntries()).toEqual([old.core.id]);
  });
});
