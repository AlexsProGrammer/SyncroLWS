import { describe, expect, it } from 'vitest';
import { syncState, type SyncInput } from './syncState';

const base: SyncInput = {
  paired: true,
  signedOut: false,
  online: true,
  inFlight: false,
  pending: 0,
  conflicts: 0,
  error: null,
};

describe('syncState', () => {
  it.each([
    [{}, 'synced'],
    [{ inFlight: true }, 'working'],
    [{ pending: 3 }, 'working'],
    [{ online: false, pending: 4 }, 'offline'],
    [{ conflicts: 2, inFlight: true }, 'conflicts'],
    [{ signedOut: true, conflicts: 2 }, 'signin'],
    [{ paired: false }, 'local'],
    [{ error: 'boom' }, 'error'],
  ] as [Partial<SyncInput>, string][])('%o is %s', (change, kind) => {
    expect(syncState({ ...base, ...change })).toBe(kind);
  });
});
