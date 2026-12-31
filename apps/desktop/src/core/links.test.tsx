import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import type { Editor } from '@tiptap/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as React from 'react';
import * as db from '@/core/db';
import * as store from '@/core/entityStore';
import { convertWikiLinks, loadLinks, reconcileEntityLinks, searchTargets, titleIndex } from '@/core/links';
import { runRepairs } from '@/core/repairs';
import { createProject, getProjectOf } from '@/core/projects';
import { RichTextEditor } from '@/ui/components/RichTextEditor';
import { findTrigger } from '@/ui/components/editor/LinkSuggestions';
import { openByTitle } from '@/ui/components/openByTitle';
import { dropFiles } from '@/ui/components/fileDrop';
import { eventBus } from '@/core/events';
import * as dialogs from '@/ui/components/ConfirmDialog';

vi.mock('@/core/files', () => ({ addFileEntry: vi.fn(async () => 'f') }));

const doc = (text: string) =>
  JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
const linkDoc = (id: string, label: string) =>
  JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'entityLink', attrs: { id, label } }] }] });
const make = async (title: string, content_json = '', aspect_type: 'note' | 'task' = 'note') =>
  (await store.createEntity({ core: { title }, aspects: [{ aspect_type, data: aspect_type === 'note' ? { content_json, content_md: '' } : {} }] })).core.id;

beforeEach(async () => {
  await db.loadProfileDB(crypto.randomUUID());
  await db.loadWorkspaceDB(crypto.randomUUID());
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('links with ids', () => {
  it('survives a rename, and the target lists it under "linked from"', async () => {
    const task = await make('Old name', '', 'task');
    const note = await make('Plan', linkDoc(task, 'Old name'));
    await reconcileEntityLinks(note);
    await store.updateCore(task, { title: 'New name' });
    await reconcileEntityLinks(note);
    const links = await loadLinks(task);
    expect(links.from.map((l) => [l.other.core.id, l.relation.kind])).toEqual([[note, 'wiki_link']]);
  });

  it('shows the current title in the editor', async () => {
    const task = await make('Old name', '', 'task');
    const view = render(<RichTextEditor contentJson={linkDoc(task, 'Old name')} onChange={() => {}} />);
    await waitFor(() => expect(view.container.querySelector('[data-entity-link]')?.textContent).toBe('Old name'));
    await act(async () => void (await store.updateCore(task, { title: 'New name' })));
    await waitFor(() => expect(view.container.querySelector('[data-entity-link]')?.textContent).toBe('New name'));
  });

  it('suggests entries after [[ and inserts the id', async () => {
    const target = await make('Zebra report');
    const ref = React.createRef<Editor | null>() as React.MutableRefObject<Editor | null>;
    const view = render(<RichTextEditor editorRef={ref} features={{ wikiLinks: true }} onChange={() => {}} />);
    await waitFor(() => expect(ref.current).toBeTruthy());
    await act(async () => void ref.current!.commands.insertContent('see [[zeb'));
    const option = await waitFor(() => view.getByRole('option'));
    await act(async () => void fireEvent.mouseDown(option.querySelector('button')!));
    expect(ref.current!.getJSON().content![0]!.content![1]).toEqual({ type: 'entityLink', attrs: { id: target, label: 'Zebra report' } });
    expect(ref.current!.getText()).toBe('see [[Zebra report]] ');
  });

  it('knows where a suggestion starts', () => {
    expect(findTrigger('see [[Ze')).toEqual({ query: 'Ze', length: 4 });
    expect(findTrigger('ask @an')).toEqual({ query: 'an', length: 3 });
    expect(findTrigger('mail a@b')).toBeNull();
    expect(findTrigger('done [[x]]')).toBeNull();
  });
});

describe('old [[Title]] links', () => {
  it('are converted when the title is unique, and otherwise kept', async () => {
    const one = await make('Alpha');
    await make('Twin');
    await make('Twin');
    const next = convertWikiLinks(doc('see [[alpha]] and [[Twin]]'), await titleIndex())!;
    expect(JSON.parse(next).content[0].content).toEqual([
      { type: 'text', text: 'see ' },
      { type: 'entityLink', attrs: { id: one, label: 'alpha' } },
      { type: 'text', text: ' and [[Twin]]' },
    ]);
    const note = await make('Source', doc('see [[Alpha]]'));
    await runRepairs();
    expect((await store.getEntity(note))!.aspects[0]!.data['content_json']).toContain('entityLink');
    await reconcileEntityLinks(note);
    expect((await loadLinks(note)).to.map((l) => l.other.core.id)).toEqual([one]);
  });

  it('offers to create a missing note, and opens the tab the target has', async () => {
    const opened: unknown[] = [];
    eventBus.on('nav:open-detail-sheet', (e) => opened.push(e));
    const confirm = vi.spyOn(dialogs, 'confirmAction').mockResolvedValue(true);
    const task = await make('Real task', '', 'task');
    await openByTitle('real task');
    expect(opened.at(-1)).toEqual({ id: task, initialAspectType: 'task' });
    await openByTitle('Not there');
    expect(confirm).toHaveBeenCalled();
    expect((await searchTargets('Not there', 'note')).map((e) => e.core.title)).toEqual(['Not there']);
    eventBus.off('nav:open-detail-sheet');
  });
});

describe('dropped files', () => {
  it('are stored and linked to the entry', async () => {
    const { addFileEntry } = await import('@/core/files');
    const file = new File(['x'], 'a.txt');
    const view = render(<div data-testid="t" {...dropFiles('entry')} />);
    fireEvent.drop(view.getByTestId('t'), { dataTransfer: { types: ['Files'], files: [file] } });
    expect(addFileEntry).toHaveBeenCalledWith(file, { attachTo: 'entry' });
  });

  it('keeps the project of an entry', async () => {
    const project = await createProject('P');
    const note = await make('n');
    await store.updateCore(note, { parent_id: project });
    expect(await getProjectOf(note)).toBe(project);
  });
});
