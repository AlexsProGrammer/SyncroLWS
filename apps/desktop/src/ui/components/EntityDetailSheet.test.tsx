import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as db from '@/core/db';
import * as store from '@/core/entityStore';
import { EntityDetailSheet } from './EntityDetailSheet';
import { useDetail } from '@/store/detailStore';

(globalThis as Record<string, unknown>)['IS_REACT_ACT_ENVIRONMENT'] = true;

const doc = (text: string) =>
  JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });

/** Lets loads, autosave timers and effects finish. */
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));

let root: Root;

async function show(entityId: string | null): Promise<void> {
  await act(async () => {
    root.render(<EntityDetailSheet entityId={entityId} open={entityId !== null} onOpenChange={() => {}} />);
  });
  await settle();
}

const editor = () => document.querySelector('.ProseMirror') as HTMLElement & { editor: import('@tiptap/core').Editor };

async function create(title: string, text: string): Promise<string> {
  const { core } = await store.createEntity({
    core: { title, description: text, description_json: doc(text) },
  });
  return core.id;
}

const stored = async (id: string) => (await store.getEntity(id))!.core;

describe('EntityDetailSheet description', () => {
  beforeEach(async () => {
    await db.loadProfileDB(crypto.randomUUID());
    await db.loadWorkspaceDB(crypto.randomUUID());
    document.body.innerHTML = '<div id="host"></div>';
    root = createRoot(document.getElementById('host')!);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
  });

  it('is unchanged after opening and closing the sheet', async () => {
    const id = await create('A', 'keep me');
    await db.getWorkspaceDB().execute('UPDATE base_entities SET dirty = 0');

    await show(id);
    await act(async () => void editor().editor.commands.focus());
    await act(async () => void editor().editor.commands.blur());
    await show(null);

    expect((await stored(id)).description).toBe('keep me');
    expect(await store.getEntitySyncState(id)).toBe('synced');
  });

  it('is unchanged after switching to another entity while open', async () => {
    const first = await create('A', 'first text');
    const second = await create('B', 'second text');

    await show(first);
    await show(second);
    expect(editor().textContent).toBe('second text');
    await show(first);
    await show(null);

    expect((await stored(first)).description).toBe('first text');
    expect((await stored(second)).description).toBe('second text');
  });

  it('saves an edit to the entity it was typed into, even when switching at once', async () => {
    const first = await create('A', 'first text');
    const second = await create('B', 'second text');

    await show(first);
    await act(async () => void editor().editor.commands.insertContentAt(1, 'edited '));
    await show(second); // before the autosave delay has passed

    expect((await stored(first)).description).toBe('edited first text');
    expect((await stored(second)).description).toBe('second text');
  });

  it('shows a change made elsewhere while there is no unsaved edit', async () => {
    const id = await create('A', 'old');
    await show(id);

    await act(async () => void (await store.updateCore(id, { description: 'new', description_json: doc('new') })));
    await settle();

    expect(editor().textContent).toBe('new');
    await show(null);
    expect((await stored(id)).description).toBe('new');
  });
});

describe('EntityDetailSheet controls', () => {
  beforeEach(async () => {
    await db.loadProfileDB(crypto.randomUUID());
    await db.loadWorkspaceDB(crypto.randomUUID());
    useDetail.setState({ mode: 'overlay', list: [] });
    document.body.innerHTML = '<button id="from">from</button><div id="host"></div>';
    root = createRoot(document.getElementById('host')!);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
  });

  const button = (name: string) =>
    document.querySelector<HTMLButtonElement>(`[aria-label="${name}"]`)!;

  async function mount(id: string, onOpenChange: (open: boolean) => void): Promise<void> {
    await act(async () => {
      root.render(<EntityDetailSheet entityId={id} open onOpenChange={onOpenChange} />);
    });
    await settle();
  }

  it('is a dialog that closes with its button and with Escape', async () => {
    const id = await create('A', 'x');
    const closed = vi.fn();
    await mount(id, closed);

    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    await act(async () => void button('Close').click());
    await act(async () => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(closed.mock.calls).toEqual([[false], [false]]);
  });

  it('gives the focus back when it closes', async () => {
    const id = await create('A', 'x');
    const from = document.getElementById('from')!;
    from.focus();
    await mount(id, () => {});
    expect(document.activeElement).not.toBe(from);
    await act(async () => root.render(<></>));
    await settle();
    expect(document.activeElement).toBe(from);
  });

  it('says whether the save worked, and tries again', async () => {
    const id = await create('A', 'x');
    await mount(id, () => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const failing = vi.spyOn(store, 'updateCore').mockRejectedValueOnce(new Error('disk full'));

    await act(async () => void editor().editor.commands.insertContentAt(1, 'new '));
    await act(() => new Promise<void>((r) => setTimeout(r, 750)));
    expect(document.body.textContent).toContain('Couldn’t save');

    failing.mockRestore();
    await act(async () => void [...document.querySelectorAll('button')].find((b) => b.textContent === 'Try again')!.click());
    await settle();
    expect(document.body.textContent).toContain('Saved');
    expect((await stored(id)).description).toBe('new x');
  });

  it('steps to the previous and next entry of the list', async () => {
    const first = await create('A', 'x');
    const second = await create('B', 'y');
    useDetail.setState({ list: [first, second] });
    await mount(first, () => {});

    expect(button('Previous entry').disabled).toBe(true);
    await act(async () => void button('Next entry').click());
    expect(useDetail.getState().entityId).toBe(second);
  });
});
