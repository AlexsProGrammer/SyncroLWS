import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as db from './db';
import {
  addRelation,
  createEntity,
  getEntity,
  listRelations,
  removeAspect,
  softDeleteEntity,
} from './entityStore';
import { emptyExpiredTrash, listTrash, purgeFromTrash, restoreFromTrash } from './trash';

const task = () =>
  createEntity({
    core: { title: 'Write report' },
    aspects: [
      { aspect_type: 'task', data: { column_id: 'doing' } },
      { aspect_type: 'note' },
    ],
  });

describe('trash', () => {
  beforeEach(async () => {
    await db.loadProfileDB(crypto.randomUUID());
    await db.loadWorkspaceDB(crypto.randomUUID());
  });

  it('brings an entry back with its column and links, but not aspects removed before', async () => {
    const { core, aspects } = await task();
    const other = await createEntity({ core: { title: 'Other' } });
    await addRelation(core.id, other.core.id, 'reference');
    await removeAspect(aspects[1]!.id);
    await new Promise((r) => setTimeout(r, 5));
    await softDeleteEntity(core.id);
    expect(await getEntity(core.id)).toBeNull();

    await restoreFromTrash(core.id);

    const back = (await getEntity(core.id))!;
    expect(back.aspects.map((a) => a.aspect_type)).toEqual(['task']);
    expect(back.aspects[0]!.data['column_id']).toBe('doing');
    expect(await listRelations(core.id)).toHaveLength(1);
    const [row] = await db
      .getWorkspaceDB()
      .select<{ dirty: number }[]>('SELECT dirty FROM base_entities WHERE id = ?', [core.id]);
    expect(row!.dirty).toBe(1);
  });

  it('lists deleted entries, newest first, with search', async () => {
    const a = await createEntity({ core: { title: 'Alpha' } });
    const b = await createEntity({ core: { title: 'Beta' } });
    await softDeleteEntity(a.core.id);
    await new Promise((r) => setTimeout(r, 5));
    await softDeleteEntity(b.core.id);

    expect((await listTrash()).map((e) => e.title)).toEqual(['Beta', 'Alpha']);
    expect((await listTrash('alp')).map((e) => e.title)).toEqual(['Alpha']);
  });

  it('deletes for good with a tombstone for the other devices', async () => {
    const { core } = await task();
    await softDeleteEntity(core.id);
    await purgeFromTrash(core.id);

    expect(await listTrash()).toEqual([]);
    const ws = db.getWorkspaceDB();
    expect(await ws.select('SELECT 1 FROM entity_aspects WHERE entity_id = ?', [core.id])).toEqual([]);
    expect(await ws.select('SELECT kind, id, dirty FROM sync_tombstones')).toEqual([
      { kind: 'core', id: core.id, dirty: 1 },
    ]);
  });

  it('empties entries older than 30 days', async () => {
    const old = await createEntity({ core: { title: 'Old' } });
    const fresh = await createEntity({ core: { title: 'Fresh' } });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(Date.now() - 31 * 86_400_000));
    await softDeleteEntity(old.core.id);
    vi.useRealTimers();
    await softDeleteEntity(fresh.core.id);

    expect(await emptyExpiredTrash()).toBe(1);
    expect((await listTrash()).map((e) => e.title)).toEqual(['Fresh']);
  });
});
