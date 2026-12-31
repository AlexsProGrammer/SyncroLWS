/// <reference types="node" />
import { afterEach, vi } from 'vitest';
import { resetDatabases } from './db';

// Persisted zustand stores need a localStorage; the node environment has none.
if (typeof window === 'undefined') {
  const items = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  });
}

vi.mock('@tauri-apps/plugin-sql', () => import('./db'));

/** Fixed paths in place of the Rust folder commands. */
vi.mock('@tauri-apps/api/core', () => ({
  convertFileSrc: (path: string) => `asset://localhost/${encodeURIComponent(path)}`,
  invoke: async (command: string, args: Record<string, string> = {}) => {
    const { uuid, profileUuid, workspaceUuid } = args;
    switch (command) {
      case 'create_profile_folder':
      case 'get_profile_path':
        return `/test/profiles/${uuid}`;
      case 'create_workspace_folder':
      case 'get_workspace_path':
        return `/test/profiles/${profileUuid}/workspaces/${workspaceUuid}`;
      case 'create_backup':
        return undefined;
      case 'execute_batch': {
        const { profileId, workspaceId, statements } = args as unknown as {
          profileId: string;
          workspaceId: string;
          statements: { sql: string; params: unknown[] }[];
        };
        // `setup.ts` and the plugin mock must share one module instance.
        const { runBatch: run } = await import('./db');
        run(`sqlite:/test/profiles/${profileId}/workspaces/${workspaceId}/data.sqlite`, statements);
        return undefined;
      }
      default:
        throw new Error(`[test] no fake for Tauri command "${command}"`);
    }
  },
}));

afterEach(() => {
  resetDatabases();
});
