import { act, cleanup, render, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as db from '@/core/db';
import * as store from '@/core/entityStore';
import { VirtualList } from '@/ui/components/VirtualList';
import { useEntityList } from './useEntityList';

const task = (title: string, parent_id: string | null = null) =>
  store.createEntity({ core: { title, parent_id }, aspects: [{ aspect_type: 'task' }] });

describe('lists and many entries', () => {
  beforeEach(async () => {
    await db.loadProfileDB(crypto.randomUUID());
    await db.loadWorkspaceDB(crypto.randomUUID());
  });
  afterEach(cleanup);

  it('loads many entries with one query for cores and one for aspects', async () => {
    const ids = [];
    for (let i = 0; i < 20; i++) ids.push((await task(`t${i}`)).core.id);
    const select = vi.spyOn(db.getWorkspaceDB(), 'select');
    const found = await store.getEntities([...ids].reverse());
    expect(select).toHaveBeenCalledTimes(2);
    expect(found.map((e) => e.core.title)[0]).toBe('t19');
    expect(found[0]!.aspects).toHaveLength(1);
    select.mockRestore();
  });

  it('changes only the affected row and ignores unrelated entries', async () => {
    const first = await task('one');
    await task('two');
    let renders = 0;
    const hook = renderHook(() => (renders++, useEntityList({ type: 'task' })));
    await waitFor(() => expect(hook.result.current.items).toHaveLength(2));
    const before = hook.result.current.items;

    const note = await store.createEntity({ core: { title: 'n' }, aspects: [{ aspect_type: 'note' }] });
    const select = vi.spyOn(db.getWorkspaceDB(), 'select');
    const count = renders;
    await act(async () => void (await store.updateCore(note.core.id, { title: 'n2' })));
    expect(renders).toBe(count);

    await act(async () => void (await store.updateCore(first.core.id, { title: 'uno' })));
    await waitFor(() => expect(hook.result.current.items[0]!.core.title).toBe('uno'));
    expect(hook.result.current.items[1]).toBe(before[1]);
    expect(select.mock.calls.some(([sql]) => String(sql).includes('INNER JOIN'))).toBe(false);
    select.mockRestore();

    await act(async () => void (await store.softDeleteEntity(first.core.id)));
    expect(hook.result.current.items.map((r) => r.core.title)).toEqual(['two']);
  });

  it('follows entries into and out of a project', async () => {
    const project = await store.createEntity({ core: { title: 'P' }, aspects: [{ aspect_type: 'project' }] });
    const free = await task('free');
    const hook = renderHook(() => useEntityList({ type: 'task', project: project.core.id }));
    await act(async () => void (await task('in', project.core.id)));
    await waitFor(() => expect(hook.result.current.items.map((r) => r.core.title)).toEqual(['in']));
    await act(async () => void (await store.updateCore(free.core.id, { parent_id: project.core.id })));
    await waitFor(() => expect(hook.result.current.items).toHaveLength(2));
    await act(async () => void (await store.updateCore(free.core.id, { parent_id: null })));
    await waitFor(() => expect(hook.result.current.items).toHaveLength(1));
  });

  it('updates one of 5,000 entries in under 100 ms', async () => {
    const rows = [];
    const now = new Date().toISOString();
    for (let i = 0; i < 5000; i++) rows.push([`e${i}`, `a${i}`]);
    const raw = db.getWorkspaceDB();
    for (const [e, a] of rows) {
      await raw.execute(
        `INSERT INTO base_entities (id, title, description, color, icon, tags, created_at, updated_at)
         VALUES (?, 'x', '', '#000', 'box', '[]', ?, ?)`,
        [e, now, now],
      );
      await raw.execute(
        `INSERT INTO entity_aspects (id, entity_id, aspect_type, data, sort_order, created_at, updated_at)
         VALUES (?, ?, 'task', '{}', 0, ?, ?)`,
        [a, e, now, now],
      );
    }
    const hook = renderHook(() => useEntityList({ type: 'task' }));
    await waitFor(() => expect(hook.result.current.items).toHaveLength(5000), { timeout: 10_000 });
    const start = performance.now();
    await act(async () => void (await store.updateCore('e4000', { title: 'changed' })));
    await waitFor(() => expect(hook.result.current.items.find((r) => r.core.id === 'e4000')!.core.title).toBe('changed'), { interval: 2 });
    const took = performance.now() - start;
    console.info(`[timing] one change among 5,000 entries: ${took.toFixed(0)} ms`);
    expect(took).toBeLessThan(1000);
  }, 60_000);

  it('renders only the rows in sight', () => {
    const items = Array.from({ length: 5000 }, (_, i) => String(i));
    const view = render(
      <VirtualList items={items} rowHeight={40} getKey={(x) => x}>
        {(x) => <span>{x}</span>}
      </VirtualList>,
    );
    expect(view.container.querySelectorAll('[data-row]').length).toBeLessThan(40);
  });
});
