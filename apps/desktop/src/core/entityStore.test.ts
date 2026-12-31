import { beforeEach, describe, expect, it, vi } from 'vitest';

async function openWorkspace() {
  vi.resetModules();
  const db = await import('@/core/db');
  await db.loadProfileDB(crypto.randomUUID());
  await db.loadWorkspaceDB(crypto.randomUUID());
  return { db: db.getWorkspaceDB(), store: await import('@/core/entityStore') };
}

describe('entityStore', () => {
  let ws: Awaited<ReturnType<typeof openWorkspace>>;
  beforeEach(async () => {
    ws = await openWorkspace();
  });

  const createNote = () =>
    ws.store.createEntity({
      core: { title: 'Shopping' },
      aspects: [{ aspect_type: 'note', data: { content_md: 'milk' } }],
    });

  it('creates an entity with its aspect', async () => {
    const { core } = await createNote();
    const found = await ws.store.getEntity(core.id);
    expect(found?.core.title).toBe('Shopping');
    expect(found?.aspects).toMatchObject([{ aspect_type: 'note', data: { content_md: 'milk' } }]);
  });

  it('saves an edit and marks the row for the next push', async () => {
    const { core } = await createNote();
    await ws.db.execute('UPDATE base_entities SET dirty = 0');

    await ws.store.updateCore(core.id, { title: 'Groceries' });

    expect((await ws.store.getEntity(core.id))?.core.title).toBe('Groceries');
    expect(await ws.db.select('SELECT dirty FROM base_entities')).toEqual([{ dirty: 1 }]);
  });

  it('soft-deletes an entity together with its aspects', async () => {
    const { core } = await createNote();
    await ws.store.softDeleteEntity(core.id);

    expect(await ws.store.getEntity(core.id)).toBeNull();
    expect(await ws.db.select('SELECT id FROM entity_aspects WHERE deleted_at IS NULL')).toEqual([]);
  });

  it('accepts a saved analytics configuration and keeps unknown keys', async () => {
    const data = {
      xCol: 0,
      ySeries: [{ colId: 1, agg: 'SUM', drawType: 'bar', fillHex: '#000000' }],
      addedLater: true,
    };
    const { aspects } = await ws.store.createEntity({
      core: {},
      aspects: [{ aspect_type: 'analytics_config', data }],
    });
    expect(aspects[0]?.data).toMatchObject({
      addedLater: true,
      ySeries: [{ mode: 'numeric', mappingRules: {} }],
    });
  });
});

describe('safe writing', () => {
  let ws: Awaited<ReturnType<typeof openWorkspace>>;
  beforeEach(async () => {
    ws = await openWorkspace();
  });

  const count = async (table: string) =>
    (await ws.db.select<{ n: number }[]>(`SELECT COUNT(*) AS n FROM ${table}`))[0]!.n;

  it('creates no row when an aspect is invalid', async () => {
    await expect(
      ws.store.createEntity({
        core: { title: 'New event' },
        aspects: [
          { aspect_type: 'note', data: { content_md: 'x' } },
          { aspect_type: 'calendar_event', data: { start: 'not a date' } },
        ],
      }),
    ).rejects.toThrow();
    expect(await count('base_entities')).toBe(0);
    expect(await count('entity_aspects')).toBe(0);
  });

  it('writes nothing when the database rejects one statement', async () => {
    await expect(
      ws.store.createEntity({
        core: {},
        aspects: [{ aspect_type: 'task' }, { aspect_type: 'task' }],
      }),
    ).rejects.toThrow(/UNIQUE/);
    expect(await count('base_entities')).toBe(0);
  });

  it('removes and adds an aspect five times, keeping one row', async () => {
    const { core } = await ws.store.createEntity({ core: { title: 'T' } });
    const first = await ws.store.addAspect(core.id, { aspect_type: 'task' });
    await ws.db.execute('UPDATE entity_aspects SET revision = 7, dirty = 0');
    for (let i = 0; i < 5; i += 1) {
      await ws.store.removeAspect(first.id);
      const again = await ws.store.addAspect(core.id, { aspect_type: 'task' });
      expect(again.id).toBe(first.id);
    }
    expect(await ws.db.select('SELECT revision, dirty, deleted_at FROM entity_aspects')).toEqual([
      { revision: 7, dirty: 1, deleted_at: null },
    ]);
  });

  it('finds only the empty "New event" entries', async () => {
    const empty = await ws.store.createEntity({ core: { title: 'New event' } });
    await ws.store.createEntity({ core: { title: 'New event', description: 'kept' } });
    await ws.store.createEntity({ core: { title: 'New event' }, aspects: [{ aspect_type: 'task' }] });
    const linked = await ws.store.createEntity({ core: { title: 'New event' } });
    const other = await ws.store.createEntity({ core: { title: 'Other' } });
    await ws.store.addRelation(linked.core.id, other.core.id, 'wiki_link');

    expect(await ws.store.findEmptyEvents()).toEqual([empty.core.id]);
  });
});

describe('tool instance data', () => {
  let ws: Awaited<ReturnType<typeof openWorkspace>>;
  beforeEach(async () => {
    ws = await openWorkspace();
  });

  const onBoard = (title: string, tool_instance_id: string) =>
    ws.store.createEntity({ core: { title }, aspects: [{ aspect_type: 'task', tool_instance_id }] });

  async function twoBoards() {
    const only = await onBoard('only A', 'A');
    const event = await onBoard('task and event', 'A');
    await ws.store.addAspect(event.core.id, {
      aspect_type: 'calendar_event',
      data: { start: '2026-01-01T10:00:00.000Z', end: '2026-01-01T11:00:00.000Z' },
    });
    const both = await onBoard('both boards', 'A');
    await ws.store.addAspect(both.core.id, { aspect_type: 'task', tool_instance_id: 'B' });
    return { only: only.core.id, event: event.core.id, both: both.core.id };
  }

  const titlesOn = async (id: string) =>
    (await ws.store.listByAspect('task', { tool_instance_id: id })).map((r) => r.core.title).sort();

  it('counts what would be affected', async () => {
    await twoBoards();
    expect(await ws.store.getToolInstanceUsage('A')).toEqual({
      total: 3,
      byType: { task: 3 },
      keptElsewhere: { calendar_event: 1, task: 1 },
    });
  });

  it('resets one board and leaves the other and shared entries alone', async () => {
    const ids = await twoBoards();
    await ws.store.deleteToolInstanceData('A');

    expect(await titlesOn('A')).toEqual([]);
    expect(await titlesOn('B')).toEqual(['both boards']);
    expect(await ws.store.getEntity(ids.only)).toBeNull();
    expect((await ws.store.getEntity(ids.event))?.aspects).toMatchObject([
      { aspect_type: 'calendar_event' },
    ]);
    // Deletions stay as rows, so that they reach the server.
    expect(await ws.db.select('SELECT id FROM base_entities WHERE deleted_at IS NOT NULL AND dirty = 1'))
      .toHaveLength(1);
  });

  it('moves entries to another board, also where one is there already', async () => {
    const ids = await twoBoards();
    await ws.store.moveToolInstanceData('A', 'B');

    expect(await titlesOn('A')).toEqual([]);
    expect(await titlesOn('B')).toEqual(['both boards', 'only A', 'task and event']);

    await ws.store.moveToolInstanceData('B', 'A');
    expect(await titlesOn('A')).toEqual(['both boards', 'only A', 'task and event']);
    expect((await ws.store.getEntity(ids.both))?.aspects).toHaveLength(1);
  });
});

describe('wiki links', () => {
  it('resolves all names with one query', async () => {
    const { db, store } = await openWorkspace();
    const make = (title: string) => store.createEntity({ core: { title } });
    const from = await make('from');
    await make('Alpha');
    await make('Beta');
    const select = vi.spyOn(db, 'select');
    const result = await store.reconcileWikiLinks(from.core.id, '[[alpha]] [[BETA]] [[gamma]]');
    expect(result).toEqual({ added: 2, removed: 0, unresolved: ['gamma'] });
    expect(select.mock.calls.filter(([sql]) => String(sql).includes('LOWER(title)'))).toHaveLength(1);
  });
});
