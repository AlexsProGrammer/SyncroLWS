import { beforeEach, describe, expect, it, vi } from 'vitest';

async function openWorkspace() {
  vi.resetModules();
  const db = await import('@/core/db');
  await db.loadProfileDB(crypto.randomUUID());
  const workspaceId = crypto.randomUUID();
  await db.loadWorkspaceDB(workspaceId);
  return {
    ws: await db.openWorkspaceDB(workspaceId),
    store: await import('@/core/entityStore'),
    conflicts: await import('@/core/sync/conflicts'),
    tools: await import('@/core/toolInstances'),
  };
}

const doc = (name: string) => ({ snapshot: { elements: [{ id: name }] } });

describe('canvas documents', () => {
  let t: Awaited<ReturnType<typeof openWorkspace>>;
  beforeEach(async () => {
    t = await openWorkspace();
  });

  const save = (instance: string, name: string, extra: object = {}) =>
    t.store.saveCanvasDocument(t.ws, {
      toolInstanceId: instance,
      title: 'Sketch',
      document: doc(name),
      ...extra,
    });
  const select = <T>(sql: string) => t.ws.db.select<T[]>(sql);

  it('keeps one entry per canvas, with the same id on every device', async () => {
    const instance = crypto.randomUUID();
    await save(instance, 'one');
    await save(instance, 'two');
    const rows = await select<{ id: string; entity_id: string }>(
      `SELECT id, entity_id FROM entity_aspects`,
    );
    expect(rows).toHaveLength(1);

    const other = await openWorkspace();
    await other.store.saveCanvasDocument(other.ws, {
      toolInstanceId: instance,
      title: 'Sketch',
      document: doc('elsewhere'),
    });
    expect(await other.ws.db.select(`SELECT id, entity_id FROM entity_aspects`)).toEqual(rows);
  });

  it('asks the user when the stored drawing changed meanwhile, and can keep both', async () => {
    const instance = await t.tools.createToolInstance({ toolId: 'canvas', name: 'Sketch' });
    const base = await save(instance, 'start');
    // What a download from another device does.
    await t.ws.db.execute(`UPDATE entity_aspects SET data = ?, revision = 7, dirty = 0`, [
      JSON.stringify(doc('theirs')),
    ]);
    await save(instance, 'mine', { base });

    const [conflict] = await t.conflicts.listConflicts();
    expect(conflict).toMatchObject({ kind: 'aspect', canKeepBoth: true });
    await t.conflicts.resolveConflict('aspect', conflict!.id, 'both');

    const canvases = await select<{ name: string; data: string }>(
      `SELECT t.name AS name, a.data AS data FROM entity_aspects a
        INNER JOIN workspace_tools t ON t.id = a.tool_instance_id ORDER BY t.name`,
    );
    expect(canvases.map((c) => [c.name, JSON.parse(c.data).snapshot.elements[0].id])).toEqual([
      ['Sketch', 'theirs'],
      ['Sketch (copy)', 'mine'],
    ]);
  });

  it('removes the old shape rows together with their entries', async () => {
    const instance = crypto.randomUUID();
    await t.store.createEntity({
      core: { title: 'Draw shape' },
      aspects: [
        {
          aspect_type: 'canvas_shape',
          data: { id: 'shape:1', type: 'draw' },
          tool_instance_id: instance,
        },
      ],
    });
    await save(instance, 'converted', { removeShapes: true });
    expect(await select(`SELECT title FROM base_entities WHERE deleted_at IS NULL`)).toEqual([
      { title: 'Sketch' },
    ]);
    expect(await select(`SELECT aspect_type FROM entity_aspects WHERE deleted_at IS NULL`)).toEqual([
      { aspect_type: 'canvas_document' },
    ]);
  });
});
