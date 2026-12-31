import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hand } from 'lucide-react';
import * as db from '@/core/db';
import * as store from '@/core/entityStore';
import {
  getActions,
  getCalendarSources,
  getQuickCreators,
  getTodayItems,
  loadCapabilities,
  registerCapabilities,
  unregisterCapabilities,
} from './capabilities';

const action = (id: string) => ({ id, label: id, icon: Hand, appliesTo: () => true, run: async () => {} });

describe('tool interface', () => {
  beforeEach(async () => {
    await db.loadProfileDB(crypto.randomUUID());
    await db.loadWorkspaceDB(crypto.randomUUID());
  });

  it('takes a tool that consists of nothing but capabilities.ts', async () => {
    const entity = await store.createEntity({ core: { title: 'x' } });
    loadCapabilities({
      '../modules/hello/capabilities.ts': {
        capabilities: {
          actions: [action('hello')],
          quickCreate: { label: 'Hello', create: async () => 'id' },
          todayItems: async () => [{ id: 'h', section: 'Hello', order: 1, title: 'hi' }],
        },
      },
    });
    expect(getActions(entity).map((a) => a.id)).toContain('hello');
    expect(getQuickCreators().map((c) => c.label)).toContain('Hello');
    expect((await getTodayItems('2026-07-06')).map((i) => i.title)).toContain('hi');
    unregisterCapabilities('hello');
  });

  it('keeps the other tools when one fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const entity = await store.createEntity({ core: { title: 'x' }, aspects: [{ aspect_type: 'task' }] });
    registerCapabilities('broken', {
      actions: [{ ...action('b'), appliesTo: () => { throw new Error('boom'); } }],
      todayItems: async () => { throw new Error('boom'); },
    });
    expect(getActions(entity).map((a) => a.id)).toEqual(expect.arrayContaining(['start-timer', 'toggle-done']));
    expect((await getTodayItems('2026-07-06')).length).toBeGreaterThan(0);
    unregisterCapabilities('broken');
    vi.restoreAllMocks();
  });

  it('offers the same action of two tools once, and the sources of the built-in tools', async () => {
    const entity = await store.createEntity({
      core: { title: 'x' },
      aspects: [{ aspect_type: 'task' }, { aspect_type: 'calendar_event', data: { start: '2026-07-06', end: '2026-07-07', all_day: true } }],
    });
    expect(getActions(entity).filter((a) => a.id === 'start-timer')).toHaveLength(1);
    expect(getCalendarSources().map((s) => s.id).sort()).toEqual(
      ['events', 'habits', 'project-dates', 'tasks', 'time-logs'],
    );
  });
});
