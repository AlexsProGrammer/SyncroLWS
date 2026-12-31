import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import * as db from '@/core/db';
import * as store from '@/core/entityStore';
import * as tools from '@/core/toolInstances';
import { loadColumns, moveColumn, newColumn, saveColumns } from '@/core/columns';
import { TasksView } from './TasksView';

(globalThis as Record<string, unknown>)['IS_REACT_ACT_ENVIRONMENT'] = true;
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));

async function board() {
  await db.loadProfileDB(crypto.randomUUID());
  await db.loadWorkspaceDB(crypto.randomUUID());
  return tools.createToolInstance({ toolId: 'tasks', name: 'Board' });
}

describe('Kanban columns', () => {
  it('stay saved, next to a shortcut', async () => {
    const id = await board();
    const columns = [...(await loadColumns(id)), newColumn('Review')];
    await saveColumns(id, columns);
    await tools.updateToolConfig(id, { shortcut: '7' });

    expect(await loadColumns(id)).toEqual(columns);
    expect((await tools.getToolConfig(id))['shortcut']).toBe('7');
    expect(columns.at(-1)!.id).not.toContain('review');
    expect(moveColumn(columns, columns.at(-1)!.id, -1)[2]!.name).toBe('Review');
  });

  it('are shown after reopening, and no task is hidden', async () => {
    const id = await board();
    await saveColumns(id, [...(await loadColumns(id)), newColumn('Review')]);
    await store.createEntity({
      core: { title: 'orphaned card' },
      aspects: [{ aspect_type: 'task', data: { column_id: 'gone' }, tool_instance_id: id }],
    });
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    await act(async () => root.render(<TasksView toolInstanceId={id} />));
    await settle();

    const headings = [...host.querySelectorAll('h3')].map((h) => h.textContent);
    expect(headings).toEqual(['Without column', 'To Do', 'In Progress', 'Done', 'Review']);
    expect(host.textContent).toContain('orphaned card');
    await act(async () => root.unmount());
  });
});
