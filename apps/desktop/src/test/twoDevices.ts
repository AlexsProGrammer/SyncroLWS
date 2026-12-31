/**
 * Two desktop instances that sync through one real backend. Each device gets
 * its own copy of the app modules and therefore its own databases and stores.
 *
 * Needs `TEST_DATABASE_URL` (see `apps/backend/test/database.ts`).
 */
/// <reference types="node" />
import { spawn } from 'node:child_process';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { vi } from 'vitest';

interface ServerInfo {
  url: string;
  profileId: string;
  devices: { id: string; token: string }[];
}

export async function startTwoDevices() {
  const backend = path.resolve(__dirname, '../../../backend');
  const child = spawn(process.execPath, ['--import', 'tsx', 'test/serve.ts'], {
    cwd: backend,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => (stderr += chunk));
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));

  const output = createInterface({ input: child.stdout });
  const info = await new Promise<ServerInfo>((resolve, reject) => {
    output.on('line', (line) => {
      if (line.startsWith('{"ready":true')) resolve(JSON.parse(line) as ServerInfo);
    });
    child.once('exit', (code) => reject(new Error(`test backend exited (${code}):\n${stderr}`)));
  });

  const workspaceId = crypto.randomUUID();

  async function openDevice(index: number) {
    vi.resetModules();
    const db = await import('@/core/db');
    const store = await import('@/core/entityStore');
    const sync = await import('@/core/sync');
    const { syncEngine } = sync;
    const tools = await import('@/core/toolInstances');
    const { eventBus } = await import('@/core/events');
    const failOnError = () => {
      const { lastError } = useSyncStore.getState();
      if (lastError) throw new Error(`[device ${index}] sync failed: ${lastError}`);
    };
    const { useSyncStore } = await import('@/store/syncStore');

    // Separate profile folders, or both devices would share the fake files.
    await db.loadProfileDB(`${info.profileId}-device${index}`);
    await db.loadWorkspaceDB(workspaceId);
    useSyncStore.setState({
      syncUrl: info.url,
      deviceToken: info.devices[index]!.token,
      isSyncActive: true,
      online: true,
    });

    return {
      store,
      db,
      tools,
      /** The whole sync module of this device. */
      engine: sync,
      events: eventBus,
      syncState: () => useSyncStore.getState(),
      workspaceId,
      setSyncActive: (isSyncActive: boolean) => useSyncStore.setState({ isSyncActive }),
      async sync() {
        await syncEngine.syncNow();
        failOnError();
      },
      async uploadEverythingAgain() {
        await syncEngine.uploadEverythingAgain();
        failOnError();
      },
    };
  }

  return {
    first: await openDevice(0),
    second: await openDevice(1),
    /** Delete all entries on the server, as the old migration script did. */
    async loseServerEntities() {
      const done = new Promise<void>((resolve) => {
        const listen = (line: string) => {
          if (line !== 'lost') return;
          output.off('line', listen);
          resolve();
        };
        output.on('line', listen);
      });
      child.stdin.write('lose-entities\n');
      await done;
    },
    async stop() {
      child.stdin.end();
      await exited;
    },
  };
}
