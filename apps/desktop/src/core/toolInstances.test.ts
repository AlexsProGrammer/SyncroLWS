import { beforeEach, describe, expect, it } from 'vitest';
import * as db from './db';
import { createToolInstance, getToolConfig } from './toolInstances';

describe('tool instances', () => {
  beforeEach(async () => {
    await db.loadProfileDB(crypto.randomUUID());
    await db.loadWorkspaceDB(crypto.randomUUID());
  });

  it('saves the default shortcut unless another tool already has it', async () => {
    const a = await createToolInstance({ toolId: 'tasks', name: 'Tasks', shortcut: '2' });
    const b = await createToolInstance({ toolId: 'tasks', name: 'More', shortcut: '2' });
    const c = await createToolInstance({ toolId: 'notes', name: 'Notes' });

    expect((await getToolConfig(a))['shortcut']).toBe('2');
    expect((await getToolConfig(b))['shortcut']).toBeUndefined();
    expect((await getToolConfig(c))['shortcut']).toBeUndefined();
  });
});
