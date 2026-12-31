import { beforeEach, describe, expect, it } from 'vitest';
import * as db from '@/core/db';
import * as store from '@/core/entityStore';

const search = async (q: string, filters?: Parameters<typeof db.ftsSearch>[1]) =>
  (await db.ftsSearch(q, filters)).map((m) => m.id);

async function note(title: string, content_md = '', tags: string[] = []) {
  const { core } = await store.createEntity({
    core: { title, tags },
    aspects: [{ aspect_type: 'note', data: { content_md } }],
  });
  return core.id;
}

describe('search', () => {
  beforeEach(async () => {
    await db.loadProfileDB(crypto.randomUUID());
    await db.loadWorkspaceDB(crypto.randomUUID());
  });

  it('finds parts of words, in any order, also in note text', async () => {
    const id = await note('Important plan', 'a zebra crossing, Überweisung');
    for (const q of ['impor', 'plan important', 'zebra', 'uberweis', 'plan, zeb']) {
      expect(await search(q), q).toEqual([id]);
    }
    expect(await search('plan giraffe')).toEqual([]);
    expect(await search('"*(')).toEqual([]);
    expect((await db.ftsSearch('zebra'))[0]!.snippet).toContain('\u0002zebra\u0003');
  });

  it('follows later changes to text, lists and aspects', async () => {
    const { core, aspects } = await store.createEntity({
      core: { title: 'x' },
      aspects: [{ aspect_type: 'task', data: { checklist: [{ id: '1', text: 'sandpaper' }] } }],
    });
    expect(await search('sandpaper')).toEqual([core.id]);
    await store.updateAspect(aspects[0]!.id, {
      data: { checklist: [], comments: [{ id: 'c', text: 'varnish', created_at: new Date().toISOString() }] },
    });
    expect(await search('sandpaper')).toEqual([]);
    expect(await search('varnish')).toEqual([core.id]);
    await store.addAspect(core.id, { aspect_type: 'bookmark', data: { url: 'https://example.org/oak' } });
    expect(await search('oak')).toEqual([core.id]);
    await store.softDeleteEntity(core.id);
    expect(await search('oak')).toEqual([]);
  });

  it('leaves out pomodoro breaks and canvas shapes', async () => {
    for (const phase of ['short_break', 'long_break']) {
      await store.createEntity({
        core: { title: 'pause' },
        aspects: [{ aspect_type: 'pomodoro_session', data: { phase } }],
      });
    }
    await store.createEntity({
      core: { title: 'pause' },
      aspects: [{ aspect_type: 'canvas_shape', data: { id: 's', type: 'geo' } }],
    });
    expect(await search('pause')).toEqual([]);
  });

  it('filters by tag across all entries', async () => {
    const old = await note('old', '', ['rare']);
    for (let i = 0; i < 205; i++) await note(`n${i}`);
    expect(await search('', { tags: ['rare'] })).toEqual([old]);
    expect(await search('n', { tags: ['rare'] })).toEqual([]);
  });

  it('indexes existing data once', async () => {
    const id = await note('before the index');
    const raw = db.getWorkspaceDB();
    await raw.execute('DELETE FROM entity_search');
    await raw.execute(`DELETE FROM sync_meta WHERE key = 'search_index'`);
    const { ensureSearchIndex } = await import('./search');
    await ensureSearchIndex(raw);
    await ensureSearchIndex(raw);
    expect(await search('before')).toEqual([id]);
  });
});
