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
