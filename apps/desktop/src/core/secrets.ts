/**
 * Tokens live in the keychain of the operating system (or, if the user agrees,
 * in a file), not in localStorage. The sync store keeps them in memory; this
 * module loads them at start and saves every change.
 */
import { t } from '@/i18n';
import { invoke } from '@tauri-apps/api/core';
import { useSyncStore } from '@/store/syncStore';
import { secretMode, setSecretMode, type SecretMode } from './secretMode';

const KINDS = ['deviceToken', 'userToken'] as const;
/** The tokens of the open profile, next to those stored per profile. */
const FLAT = 'current';

/** Secret name → value of everything the store holds. */
function tokens(): Map<string, string> {
  const state = useSyncStore.getState();
  const out = new Map<string, string>();
  for (const [slot, config] of [[FLAT, state] as const, ...Object.entries(state.profileConfigs)]) {
    for (const kind of KINDS) out.set(`${slot}:${kind}`, config[kind]);
  }
  return out;
}

async function write(mode: 'keychain' | 'file', key: string, value: string): Promise<void> {
  await invoke<void>(value ? 'secret_set' : 'secret_delete', {
    store: mode,
    key,
    ...(value ? { value } : {}),
  });
}

const read = (mode: 'keychain' | 'file', key: string) =>
  invoke<string | null>('secret_get', { store: mode, key });

async function keychainAvailable(): Promise<boolean> {
  try {
    await write('keychain', 'probe', 'ok');
    const ok = (await read('keychain', 'probe')) === 'ok';
    await write('keychain', 'probe', '');
    return ok;
  } catch (err) {
    console.warn('[secrets] no keychain:', err);
    return false;
  }
}

/** Rewrite localStorage, now without tokens (see `partialize` of the store). */
const persistStore = (): void => {
  useSyncStore.setState({});
};

/** Copy, read back, and only then remove the old ones. */
async function migrate(mode: 'keychain' | 'file'): Promise<void> {
  for (const [key, value] of tokens()) {
    if (!value) continue;
    await write(mode, key, value);
    if ((await read(mode, key)) !== value) throw new Error(t('Could not read back "{{key}}".', { key }));
  }
  setSecretMode(mode);
  persistStore();
}

async function load(mode: 'keychain' | 'file'): Promise<void> {
  const state = useSyncStore.getState();
  const slots = [FLAT, ...Object.keys(state.profileConfigs)];
  const values = new Map<string, string>();
  for (const slot of slots) {
    for (const kind of KINDS) {
      values.set(`${slot}:${kind}`, (await read(mode, `${slot}:${kind}`)) ?? '');
    }
  }
  const at = (slot: string) => ({
    deviceToken: values.get(`${slot}:deviceToken`)!,
    userToken: values.get(`${slot}:userToken`)!,
  });
  useSyncStore.setState({
    ...at(FLAT),
    profileConfigs: Object.fromEntries(
      Object.entries(state.profileConfigs).map(([id, c]) => [id, { ...c, ...at(id) }]),
    ),
  });
}

let watching: (() => void) | null = null;

/** Save every later change of a token, one after the other. */
function watch(mode: 'keychain' | 'file'): void {
  watching?.();
  let saved = tokens();
  let queue = Promise.resolve();
  watching = useSyncStore.subscribe(() => {
    const next = tokens();
    const changed = [...new Set([...saved.keys(), ...next.keys()])].filter(
      (key) => (saved.get(key) ?? '') !== (next.get(key) ?? ''),
    );
    saved = next;
    for (const key of changed) {
      queue = queue
        .then(() => write(mode, key, next.get(key) ?? ''))
        .catch((err) => console.error(`[secrets] could not save "${key}":`, err));
    }
  });
}

/** The user's answer when there is no keychain. */
export async function chooseFallback(mode: Exclude<SecretMode, 'keychain'>): Promise<void> {
  if (mode === 'file') {
    await migrate('file');
    watch('file');
  } else {
    setSecretMode('memory');
    persistStore();
  }
}

/**
 * Call once before anything uses a token. Returns false if there is no keychain
 * and the user has to choose with {@link chooseFallback}.
 */
export async function initSecrets(): Promise<boolean> {
  const mode = secretMode();
  if (mode === 'memory') return true;
  if (mode) {
    try {
      await load(mode);
    } catch (err) {
      // For example a locked keyring: the user has to sign in again.
      console.error('[secrets] could not load tokens:', err);
    }
    watch(mode);
    return true;
  }
  if (await keychainAvailable()) {
    await migrate('keychain');
    watch('keychain');
    return true;
  }
  // Nothing to protect yet: ask once there is.
  return ![...tokens().values()].some(Boolean);
}
