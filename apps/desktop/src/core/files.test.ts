import { describe, expect, it } from 'vitest';
import { previewKind } from '@/modules/file-manager/preview';
import { loadProfileDB, loadWorkspaceDB } from './db';
import { addRelation, createEntity } from './entityStore';
import { fileUsage } from './files';

describe('where a file is used', () => {
  it('finds links and notes that show it', async () => {
    await loadProfileDB(crypto.randomUUID());
    await loadWorkspaceDB(crypto.randomUUID());
    const make = async (title: string, aspect_type: 'file_attachment' | 'note' | 'task', data: Record<string, unknown>) =>
      (await createEntity({ core: { title }, aspects: [{ aspect_type, data }] })).core.id;
    const file = await make('f', 'file_attachment', { hash: 'h', name: 'f' });
    const note = await make('Note', 'note', { content_json: JSON.stringify({ type: 'doc', content: [{ type: 'image', attrs: { hash: 'h' } }] }) });
    const task = await make('Task', 'task', {});
    await make('other', 'note', {});
    await addRelation(task, file, 'attachment');
    expect((await fileUsage(file, 'h')).map((u) => u.id).sort()).toEqual([note, task].sort());
  });

  it('shows the usual kinds of files', () => {
    expect([previewKind('application/pdf', 'a'), previewKind('', 'a.md'), previewKind('video/mp4', 'a'), previewKind('application/zip', 'a.zip')]).toEqual(['pdf', 'text', 'video', null]);
  });
});
