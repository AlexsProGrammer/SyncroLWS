/** May the user change the open workspace? Checked before every local write. */
import { t } from '@/i18n';
import { useSyncStore } from '@/store/syncStore';
import { useWorkspaceStore } from '@/store/workspaceStore';

/** `workspaceId`: for a write to a workspace that is not the open one. */
export function assertCanMutate(workspaceId?: string): void {
  let readonly = false;
  let role: string | undefined;
  try {
    readonly = !!useSyncStore.getState().readonly;
    const ws = useWorkspaceStore.getState();
    const target = workspaceId ?? ws.activeWorkspaceId;
    if (target) {
      role = ws.membership.find((m) => m.workspace_id === target)?.role;
    }
  } catch {
    return; // stores unavailable — fall through (e.g. unit tests)
  }
  if (readonly) {
    throw new Error(t('Sync session is read-only. Reconnect to make changes.'));
  }
  if (role === 'viewer') {
    throw new Error(t('You have viewer access only. Ask the workspace owner for editor rights.'));
  }
  if (role === 'removed') {
    throw new Error(t('This workspace is no longer shared with you. Keep a local copy to edit it.'));
  }
}
