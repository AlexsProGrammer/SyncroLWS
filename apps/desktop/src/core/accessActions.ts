/** What the user can do with a workspace they lost access to. */
import { invoke } from '@tauri-apps/api/core';
import { useProfileStore } from '@/store/profileStore';
import { useWorkspaceStore } from '@/store/workspaceStore';
import { transferWorkspaceToProfile } from './workspaceIO';

/** Replace the shared workspace with a private one holding the same content. */
export async function keepLocalCopy(workspaceId: string): Promise<void> {
  const profileId = useProfileStore.getState().activeProfileId;
  const workspace = useWorkspaceStore.getState().workspaces.find((w) => w.id === workspaceId);
  if (!profileId || !workspace) return;
  await transferWorkspaceToProfile({
    sourceWorkspaceId: workspaceId,
    workspaceMeta: workspace,
    sourceProfileId: profileId,
    targetProfileId: profileId,
    targetProfilePath: await invoke<string>('get_profile_path', { uuid: profileId }),
    mode: 'copy',
  });
  await useWorkspaceStore.getState().deleteWorkspace(workspaceId);
  await useWorkspaceStore.getState().loadWorkspaces();
}
