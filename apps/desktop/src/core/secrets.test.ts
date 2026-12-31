/** Tokens leave localStorage only after they were read back from the keychain. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const keychain = new Map<string, string>();
let available = true;
vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (command: string, { key, value }: { key: string; value?: string }) => {
    if (!available) throw new Error('no keychain');
    if (command === 'secret_set') keychain.set(key, value!);
    if (command === 'secret_delete') keychain.delete(key);
    return command === 'secret_get' ? (keychain.get(key) ?? null) : null;
  },
}));

const stored = () => localStorage.getItem('syncrolws-sync') ?? '';

async function start() {
  vi.resetModules();
  const { useSyncStore } = await import('@/store/syncStore');
  const secrets = await import('./secrets');
  return { useSyncStore, secrets, ready: await secrets.initSecrets() };
}

describe('tokens', () => {
  beforeEach(() => {
    keychain.clear();
    localStorage.clear();
    available = true;
    localStorage.setItem(
      'syncrolws-sync',
      JSON.stringify({
        state: {
          deviceToken: 'device-secret',
          userToken: '',
          profileConfigs: { p1: { deviceToken: '', userToken: 'user-secret' } },
        },
        version: 0,
      }),
    );
  });

  it('moves them to the keychain and loads them at the next start', async () => {
    await start();
    expect(stored()).not.toContain('secret');

    const again = await start();
    expect(again.useSyncStore.getState().deviceToken).toBe('device-secret');
    expect(again.useSyncStore.getState().profileConfigs['p1']!.userToken).toBe('user-secret');
  });

  it('removes a token from the keychain on sign-out', async () => {
    const { useSyncStore } = await start();
    useSyncStore.getState().clearUserSession('p1');
    await vi.waitFor(() => expect([...keychain.values()]).not.toContain('user-secret'));
  });

  it('leaves them where they are and asks if there is no keychain', async () => {
    available = false;
    const { ready, secrets } = await start();
    expect(ready).toBe(false);
    expect(stored()).toContain('device-secret');

    await secrets.chooseFallback('memory');
    expect(stored()).not.toContain('secret');
  });
});
