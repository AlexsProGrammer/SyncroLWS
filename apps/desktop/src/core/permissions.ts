/** May the user change the open workspace? Checked before every local write. */
import { useSyncStore } from '@/store/syncStore';
import { useWorkspaceStore } from '@/store/workspaceStore';

export function assertCanMutate(): void {
  let readonly = false;
  let role: string | undefined;
  try {
    readonly = !!useSyncStore.getState().readonly;
    const ws = useWorkspaceStore.getState();
    if (ws.activeWorkspaceId) {
      role = ws.membership.find((m) => m.workspace_id === ws.activeWorkspaceId)?.role;
    }
  } catch {
    return; // stores unavailable — fall through (e.g. unit tests)
  }
  if (readonly) {
    throw new Error('Sync session is read-only. Reconnect to make changes.');
  }
  if (role === 'viewer') {
    throw new Error('You have viewer access only. Ask the workspace owner for editor rights.');
  }
  if (role === 'removed') {
    throw new Error('This workspace is no longer shared with you. Keep a local copy to edit it.');
  }
}
