// @vitest-environment node
// Real network requests: jsdom's AbortSignal does not work with Node's fetch.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startTwoDevices } from '@/test/twoDevices';

type Devices = Awaited<ReturnType<typeof startTwoDevices>>;
type Device = Devices['first'];

const tools = (device: Device) =>
  device.db
    .getWorkspaceDB()
    .select<{ name: string; config: string }[]>(
      `SELECT name, config FROM workspace_tools WHERE deleted_at IS NULL ORDER BY sort_order`,
    );
const workspaces = (device: Device) =>
  device.db
    .getDB()
    .select<{ name: string }[]>(`SELECT name FROM workspaces WHERE deleted_at IS NULL`);

describe.skipIf(!process.env['TEST_DATABASE_URL'])('a second device', () => {
  let devices: Devices;
  let first: Device;
  let second: Device;
  beforeEach(async () => {
    devices = await startTwoDevices();
    ({ first, second } = devices);
  }, 30_000);
  afterEach(async () => {
    first.engine.syncEngine.stop();
    second.engine.syncEngine.stop();
    await devices?.stop();
  });

  async function addWorkspace(device: Device, name: string): Promise<void> {
    const now = new Date().toISOString();
    await device.db
      .getDB()
      .execute(
        `INSERT INTO workspaces (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)`,
        [device.workspaceId, name, now, now],
      );
  }

  it('gets the workspace and its boards, renames and deletions included', async () => {
    await addWorkspace(first, 'Work');
    const board = await first.tools.createToolInstance({ toolId: 'tasks', name: 'Board' });
    await first.sync();
    await second.sync();
    expect(await workspaces(second)).toEqual([{ name: 'Work' }]);
    expect((await tools(second)).map((t) => t.name)).toEqual(['Board']);

    await second.tools.renameToolInstance(board, 'Sprint');
    await second.sync();
    await first.sync();
    expect((await tools(first)).map((t) => t.name)).toEqual(['Sprint']);

    await second.tools.removeToolInstance(board);
    await second.sync();
    await first.sync();
    expect(await tools(first)).toEqual([]);
  });

  it('keeps a shortcut and a column that were added on different devices', async () => {
    const board = await first.tools.createToolInstance({ toolId: 'tasks', name: 'Board' });
    await first.sync();
    await second.sync();

    await first.tools.updateToolConfig(board, { shortcut: '3' });
    await second.tools.updateToolConfig(board, { columns: ['Review'] });
    await first.sync();
    await second.sync();
    await first.sync();

    for (const device of [first, second]) {
      expect(JSON.parse((await tools(device))[0]!.config)).toEqual({
        shortcut: '3',
        columns: ['Review'],
      });
    }
    expect(await second.engine.listConflicts()).toEqual([]);
  });

  it('asks when both devices rename the same board', async () => {
    const board = await first.tools.createToolInstance({ toolId: 'tasks', name: 'Board' });
    await first.sync();
    await second.sync();

    await first.tools.renameToolInstance(board, 'From the first');
    await second.tools.renameToolInstance(board, 'From the second');
    await first.sync();
    await second.sync();
    expect(await second.engine.listConflicts()).toMatchObject([{ kind: 'tool', id: board }]);

    await second.engine.resolveConflict('tool', board, 'theirs');
    await second.sync();
    expect((await tools(second))[0]!.name).toBe('From the first');
  });

  it('keeps both changes to a workspace made on different devices', async () => {
    await addWorkspace(first, 'Work');
    await first.sync();
    await second.sync();

    const change = (device: Device, set: string) =>
      device.db
        .getDB()
        .execute(`UPDATE workspaces SET ${set}, updated_at = ?`, [new Date().toISOString()]);
    await change(first, `name = 'Office'`);
    await change(second, `color = '#000000'`);
    await first.sync();
    await second.sync();
    await first.sync();

    for (const device of [first, second]) {
      const [row] = await device.db
        .getDB()
        .select<{ name: string; color: string }[]>(`SELECT name, color FROM workspaces`);
      expect(row).toEqual({ name: 'Office', color: '#000000' });
    }
  });
});
