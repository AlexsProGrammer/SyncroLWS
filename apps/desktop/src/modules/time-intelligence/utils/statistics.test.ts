import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as db from '@/core/db';
import * as store from '@/core/entityStore';
import { parseTimeLogDescription, setWorkKeywords, DEFAULT_WORK_KEYWORDS } from '@/core/time/logParser';
import { applyRebucket, loadKeywords, planRebucket, saveKeywords } from '@/core/time/keywords';
import { getTimeWindowStats } from '@/core/time/metrics';

afterEach(() => {
  vi.useRealTimers();
  setWorkKeywords(DEFAULT_WORK_KEYWORDS);
});

async function openWorkspace() {
  await db.loadProfileDB(crypto.randomUUID());
  await db.loadWorkspaceDB(crypto.randomUUID());
}

const log = (title: string, start: string, tags: string[] = []) =>
  store.createEntity({
    core: { title, tags },
    aspects: [{ aspect_type: 'time_log', data: { start: new Date(start).toISOString(), duration_seconds: 3600 } }],
  });

describe('categories compare whole words', () => {
  it.each([
    ['Social dinner', 'life'],
    ['Community garden', 'life'],
    ['client call', 'work'],
    ['uni lab', 'school_uni'],
  ])('%s', (text, bucket) => {
    expect(parseTimeLogDescription(text).bucket).toBe(bucket);
  });

  it('allows prefixes with *', () => {
    setWorkKeywords(['program*']);
    expect(parseTimeLogDescription('Programming').bucket).toBe('work');
    expect(parseTimeLogDescription('reprogram').bucket).toBe('life');
  });
});

describe('saved keywords', () => {
  beforeEach(openWorkspace);

  it('are loaded again, and entries are only changed on request', async () => {
    const { core } = await log('gardening', '2026-07-01T10:00', ['bucket:life']);
    await saveKeywords({ school: [], work: ['garden*'] });
    setWorkKeywords(DEFAULT_WORK_KEYWORDS);
    expect((await loadKeywords()).work).toEqual(['garden*']);

    const changes = await planRebucket();
    expect(changes).toHaveLength(1);
    expect((await store.getEntity(core.id))!.core.tags).toEqual(['bucket:life']);
    await applyRebucket(changes);
    expect((await store.getEntity(core.id))!.core.tags).toEqual(['bucket:work']);
    expect(await planRebucket()).toEqual([]);
  });
});

describe('cards with an empty current period (Berlin)', () => {
  beforeEach(async () => {
    vi.useFakeTimers({ now: new Date('2026-07-15T00:30:00'), toFake: ['Date'] });
    await openWorkspace();
    await log('old', '2026-05-04T10:00');
  });

  it('show this day, week and month with 0', async () => {
    const stats = await getTimeWindowStats();
    expect(stats.dailyProfiles[0]).toMatchObject({ day: '2026-07-15', total_seconds: 0 });
    expect(stats.weeklyVelocities[0]).toMatchObject({ week: '2026-07-13', total_seconds: 0 });
    expect(stats.monthlyBounds[0]).toMatchObject({ month: '2026-07', total_seconds: 0, entry_count: 0 });
    // Days without entries are part of the charts.
    expect(stats.dailyProfiles.slice(0, 3).map((d) => d.day)).toEqual(['2026-07-15', '2026-07-14', '2026-07-13']);
    expect(stats.weeklyVelocities.find((w) => w.total_seconds > 0)?.week).toBe('2026-05-04');
  });

  it('count a log just after midnight as today', async () => {
    await log('night', '2026-07-15T00:10');
    const stats = await getTimeWindowStats();
    expect(stats.dailyProfiles[0]).toMatchObject({ day: '2026-07-15', total_seconds: 3600 });
  });
});
