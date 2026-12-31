/** What the header says about syncing: the one state that matters most. */
export interface SyncInput {
  paired: boolean;
  /** A team profile whose session has ended. */
  signedOut: boolean;
  online: boolean;
  inFlight: boolean;
  pending: number;
  conflicts: number;
  error: string | null;
}

export type SyncKind = 'signin' | 'local' | 'conflicts' | 'offline' | 'working' | 'error' | 'synced';

export function syncState(s: SyncInput): SyncKind {
  if (s.signedOut) return 'signin';
  if (!s.paired) return 'local';
  if (s.conflicts > 0) return 'conflicts';
  if (!s.online) return 'offline';
  if (s.inFlight) return 'working';
  if (s.error) return 'error';
  return s.pending > 0 ? 'working' : 'synced';
}
