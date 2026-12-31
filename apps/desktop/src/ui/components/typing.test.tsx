import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as db from '@/core/db';
import * as store from '@/core/entityStore';
import { ai } from '@/core/ai';
import { AspectEditor as NoteEditor } from '@/modules/notes/AspectEditor';
import { ChecklistEditor } from '@/modules/tasks/ChecklistEditor';
import type { ChecklistItem } from '@syncrohws/shared-types';
import { EntityDetailSheet } from './EntityDetailSheet';

(globalThis as Record<string, unknown>)['IS_REACT_ACT_ENVIRONMENT'] = true;

const wait = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
let root: Root;

/** Type like a user: through the native setter, so that React notices. */
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const press = (input: Element, key: string) =>
  act(async () => void input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })));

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

describe('typing', () => {
  it('loses no letter of a title when the database is slow', async () => {
    const { core } = await store.createEntity({ core: { title: '' } });
    const raw = db.getWorkspaceDB();
    const select = raw.select.bind(raw);
    vi.spyOn(raw, 'select').mockImplementation(async (...args) => {
      await new Promise((resolve) => setTimeout(resolve, 150));
      return select(...args) as never;
    });
    await act(async () => root.render(<EntityDetailSheet entityId={core.id} open onOpenChange={() => {}} />));
    await wait(400);
    const input = () => document.querySelector<HTMLInputElement>('input[placeholder="Untitled"]')!;
    await act(async () => input().focus());

    const text = 'a fairly long title, typed for about ten seconds with a pause now and then to let it save';
    for (let i = 1; i <= text.length; i++) {
      await type(input(), text.slice(0, i));
      // Every few letters a pause long enough to save and reload.
      await wait(i % 8 === 0 ? 450 : 80);
      expect(input().value).toBe(text.slice(0, i));
    }
    await act(async () => input().blur());
    await wait(600);
    expect((await store.getEntity(core.id))!.core.title).toBe(text);
  }, 40_000);

  it('adds and removes checklist rows with Enter and Backspace', async () => {
    let saved: ChecklistItem[] = [];
    const render = () =>
      act(async () => root.render(<ChecklistEditor items={[]} onChange={(items) => (saved = items)} />));
    await render();
    const rows = () => [...document.querySelectorAll<HTMLInputElement>('input[aria-label="Checklist item"]')];
    await act(async () => document.querySelector('button:last-of-type')!.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await type(rows()[0]!, 'first');
    await press(rows()[0]!, 'Enter');
    expect(rows()).toHaveLength(2);
    expect(document.activeElement).toBe(rows()[1]);
    await press(rows()[1]!, 'Backspace');
    expect(rows()).toHaveLength(1);
    expect(saved).toMatchObject([{ text: 'first', checked: false }]);
  });

  it('shows an AI summary in the editor, and it survives the next edit', async () => {
    const settings = await import('@/core/ai');
    vi.spyOn(settings, 'getAISettings').mockResolvedValue({ enabled: true } as never);
    vi.spyOn(ai, 'summarize').mockResolvedValue('short version');
    const text = 'A note that is long enough to be summarized by the model.';
    const { core, aspects } = await store.createEntity({
      core: { title: 'n' },
      aspects: [{ aspect_type: 'note', data: { content_md: text } }],
    });
    const changes: Record<string, unknown>[] = [];
    await act(async () =>
      root.render(<NoteEditor core={core} aspect={aspects[0]!} onChange={(d) => changes.push(d)} onRemove={() => {}} />),
    );
    const button = [...document.querySelectorAll('button')].find((b) => b.textContent === 'AI summarize')!;
    await act(async () => void button.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await wait(800);

    const editor = document.querySelector('.ProseMirror') as HTMLElement & { editor: import('@tiptap/core').Editor };
    expect(editor.textContent).toContain('AI summary: short version');
    expect(changes.at(-1)!['content_md']).toContain('AI summary: short version');
    await act(async () => void editor.editor.commands.undo());
    expect(editor.textContent).not.toContain('AI summary');
  });
});
