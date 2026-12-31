/**
 * Where tokens are kept. Apart from `secrets.ts`, because the sync store needs it
 * and `secrets.ts` needs the sync store.
 */
export type SecretMode = 'keychain' | 'file' | 'memory';

const KEY = 'syncrolws-secret-mode';

/** Null until the tokens have been moved out of localStorage. */
export function secretMode(): SecretMode | null {
  const value = globalThis.localStorage?.getItem(KEY);
  return value === 'keychain' || value === 'file' || value === 'memory' ? value : null;
}

export function setSecretMode(mode: SecretMode): void {
  localStorage.setItem(KEY, mode);
}

export const tokensStoredElsewhere = (): boolean => secretMode() !== null;

interface Tokens {
  deviceToken: string;
  userToken: string;
}

export function withoutTokens<
  T extends Tokens & { profileConfigs: Record<string, Tokens> },
>(state: T): T {
  const empty = { deviceToken: '', userToken: '' };
  return {
    ...state,
    ...empty,
    profileConfigs: Object.fromEntries(
      Object.entries(state.profileConfigs).map(([id, c]) => [id, { ...c, ...empty }]),
    ),
  };
}
