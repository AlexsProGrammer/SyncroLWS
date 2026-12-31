// @vitest-environment node
// Real network requests: jsdom's AbortSignal does not work with Node's fetch.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startTwoDevices } from '@/test/twoDevices';

type Devices = Awaited<ReturnType<typeof startTwoDevices>>;
type Device = Devices['first'];

const count = async (device: Device, table: string): Promise<number> =>
  (await device.db.getWorkspaceDB().select<{ n: number }[]>(`SELECT COUNT(*) AS n FROM ${table}`))[0]!.n;

/** Holds back every request whose URL matches, until released. */
function holdRequests(match: string) {
  const real = globalThis.fetch;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let reached!: () => void;
  const held = new Promise<void>((resolve) => (reached = resolve));
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    if (!String(input).includes(match)) return real(input, init);
    // The answer is already on its way when the device gets to see it.
    const response = await real(input, { ...init, signal: undefined });
    reached();
    await gate;
    return response;
  });
  return {
    held,
    release: () => {
      vi.stubGlobal('fetch', real);
      release();
    },
  };
}

describe.skipIf(!process.env['TEST_DATABASE_URL'])('sync engine', () => {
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

  /** One entry, known to both devices. */
  async function shared(title = 'Original'): Promise<string> {
    const { core } = await first.store.createEntity({
      core: { title },
      aspects: [{ aspect_type: 'note', data: { content_md: 'text' } }],
    });
    await first.sync();
    await second.sync();
    return core.id;
  }

  const title = async (device: Device, id: string) =>
    (await device.store.getEntity(id))?.core.title ?? null;

  it('downloads everything when several tables are longer than one page', async () => {
    for (let i = 0; i < 700; i += 1) {
      await first.store.createEntity({
        core: { title: `Entry ${i}` },
        aspects: [{ aspect_type: 'task' }],
      });
    }
    await first.sync();
    await second.sync();

    expect(await count(second, 'base_entities')).toBe(700);
    expect(await count(second, 'entity_aspects')).toBe(700);
  }, 60_000);

  it('keeps both versions when two devices edit the same title', async () => {
    const id = await shared();
    await first.store.updateCore(id, { title: 'From the first' });
    await second.store.updateCore(id, { title: 'From the second' });
    await first.sync();
    await second.sync();

    expect(await title(second, id)).toBe('From the second');
    const [conflict] = await second.engine.listConflicts();
    expect(conflict).toMatchObject({ kind: 'core', id });
    expect(conflict!.remote).toMatchObject({ title: 'From the first' });
  });

  it.each(['mine', 'theirs', 'both'] as const)(
    'ends with the same content on both devices after "%s"',
    async (choice) => {
      const id = await shared();
      await first.store.updateCore(id, { title: 'From the first' });
      await second.store.updateCore(id, { title: 'From the second' });
      await first.sync();
      await second.sync();

      await second.engine.resolveConflict('core', id, choice);
      await second.sync();
      await first.sync();

      const expected = choice === 'mine' ? 'From the second' : 'From the first';
      expect(await title(first, id)).toBe(expected);
      expect(await title(second, id)).toBe(expected);
      expect(await second.engine.listConflicts()).toEqual([]);
      const copies = choice === 'both' ? 1 : 0;
      for (const device of [first, second]) {
        expect(await count(device, "base_entities WHERE title = 'From the second (copy)'")).toBe(copies);
      }
    },
  );

  it('does not report a conflict for equal content', async () => {
    const id = await shared();
    await first.store.updateCore(id, { title: 'Same' });
    await second.store.updateCore(id, { title: 'Same' });
    await first.sync();
    await second.sync();

    expect(await second.engine.listConflicts()).toEqual([]);
    expect(await second.store.getEntitySyncState(id)).toBe('synced');
  });

  it('keeps text that is typed while a push is running', async () => {
    const id = await shared();
    await first.store.updateCore(id, { title: 'hel' });
    const push = holdRequests('sync.push');
    const running = first.sync();
    await push.held;
    await first.store.updateCore(id, { title: 'hello world' });
    push.release();
    await running;
    await first.sync();
    await second.sync();

    expect(await title(first, id)).toBe('hello world');
    expect(await title(second, id)).toBe('hello world');
  });

  it('asks when one device deletes what the other one edits', async () => {
    const id = await shared();
    await first.store.softDeleteEntity(id);
    await second.store.updateCore(id, { title: 'Still needed' });
    await first.sync();
    await second.sync();

    expect(await title(second, id)).toBe('Still needed');
    await second.engine.resolveConflict('core', id, 'mine');
    await second.sync();
    await first.sync();

    for (const device of [first, second]) {
      expect(await device.store.getEntity(id)).toMatchObject({
        core: { title: 'Still needed' },
        aspects: [{ aspect_type: 'note' }],
      });
    }
  });

  it('writes nothing of one workspace into another after a switch', async () => {
    await shared();
    await first.store.createEntity({ core: { title: 'Belongs to A' } });
    await first.sync();

    second.engine.syncEngine.start();
    await second.engine.syncEngine.syncNow();
    await first.store.createEntity({ core: { title: 'Also belongs to A' } });
    await first.sync();

    const pull = holdRequests('sync.pull');
    const running = second.engine.syncEngine.syncNow();
    await pull.held;
    const other = crypto.randomUUID();
    await second.db.loadWorkspaceDB(other);
    second.events.emit('workspace:switched', { id: other, name: 'B' });
    pull.release();
    await running;
    await second.engine.syncEngine.syncNow();

    expect(await count(second, 'base_entities')).toBe(0);
  });

  it('shows a change from the other device within two seconds', async () => {
    await shared();
    const applied: string[] = [];
    second.events.on('sync:applied', ({ coreIds }) => applied.push(...coreIds));
    second.engine.syncEngine.start();
    await vi.waitFor(() => expect(second.syncState().live).toBe(true), { timeout: 3_000 });

    const { core } = await first.store.createEntity({ core: { title: 'Live' } });
    await first.sync();

    await vi.waitFor(() => expect(applied).toContain(core.id), { timeout: 2_000 });
  });
});

describe.skipIf(!process.env['TEST_DATABASE_URL'])('sync engine, existing installations', () => {
  let devices: Devices;
  beforeEach(async () => {
    devices = await startTwoDevices();
  }, 30_000);
  afterEach(async () => {
    await devices?.stop();
  });

  it('downloads once more what was skipped before, without losing unsent edits', async () => {
    const { first, second } = devices;
    const { core } = await first.store.createEntity({ core: { title: 'Skipped' } });
    const other = await first.store.createEntity({ core: { title: 'Edited' } });
    await first.sync();
    await second.sync();

    // As an app from before this version left it: a row missing, the position
    // past it and no marker.
    const db = second.db.getWorkspaceDB();
    await second.store.updateCore(other.core.id, { title: 'Unsent' });
    await db.execute('DELETE FROM base_entities WHERE id = ?', [core.id]);
    await db.execute('DELETE FROM sync_meta');
    await second.sync();

    expect((await second.store.getEntity(core.id))?.core.title).toBe('Skipped');
    expect((await second.store.getEntity(other.core.id))?.core.title).toBe('Unsent');
  });

  it('keeps an entry the server refuses, says so, and syncs the rest', async () => {
    const { first, second } = devices;
    const bad = await first.store.createEntity({ core: { title: 'zero\u0000byte' } });
    const good = await first.store.createEntity({ core: { title: 'Fine' } });
    await first.sync();
    await second.sync();

    expect(first.syncState().refused).toHaveLength(1);
    expect(await second.store.getEntity(bad.core.id)).toBeNull();
    expect((await second.store.getEntity(good.core.id))?.core.title).toBe('Fine');

    await first.store.updateCore(bad.core.id, { title: 'Repaired' });
    await first.sync();
    await second.sync();
    expect(first.syncState().refused).toEqual([]);
    expect((await second.store.getEntity(bad.core.id))?.core.title).toBe('Repaired');
  });

  it('still syncs after a trigger that had nothing to do', async () => {
    const { first, second } = devices;
    first.setSyncActive(false);
    await first.engine.syncEngine.syncNow();
    first.setSyncActive(true);
    const { core } = await first.store.createEntity({ core: { title: 'Later' } });
    await first.sync();
    await second.sync();

    expect((await second.store.getEntity(core.id))?.core.title).toBe('Later');
  });

  it('does not ask when both devices removed the same thing', async () => {
    const { first, second } = devices;
    const { core, aspects } = await first.store.createEntity({
      core: { title: 'Gone' },
      aspects: [{ aspect_type: 'note' }],
    });
    await first.sync();
    await second.sync();
    await first.store.softDeleteEntity(core.id);
    await second.store.softDeleteEntity(core.id);
    await first.sync();
    await second.sync();

    expect(aspects).toHaveLength(1);
    expect(await second.engine.listConflicts()).toEqual([]);
    expect(second.syncState().pendingChanges).toBe(0);
  });

  it('survives 50 quick workspace switches', async () => {
    const { first, second } = devices;
    await first.store.createEntity({ core: { title: 'Belongs to A' } });
    await first.sync();

    second.engine.syncEngine.start();
    const ids = [second.workspaceId, crypto.randomUUID()];
    for (let i = 1; i <= 50; i += 1) {
      const id = ids[i % 2]!;
      await second.db.loadWorkspaceDB(id);
      second.events.emit('workspace:switched', { id, name: 'x' });
    }
    await second.db.loadWorkspaceDB(ids[1]!);
    second.events.emit('workspace:switched', { id: ids[1]!, name: 'B' });
    await second.engine.syncEngine.syncNow();
    second.engine.syncEngine.stop();

    expect(await count(second, 'base_entities')).toBe(0);
  });
});
