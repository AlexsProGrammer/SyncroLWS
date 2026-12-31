/** Which projects have a share link: what is added to them can be seen there. */
import { getCurrentWorkspaceId, getProfileSetting, setProfileSetting } from './db';
import { chainOf, loadTree } from './projects';
import { useSyncStore } from '@/store/syncStore';
import { useProfileStore } from '@/store/profileStore';

interface ShareLink {
  parent_entity_id: string | null;
  workspace_id: string;
  revoked_at: string | null;
  expires_at: string | null;
}

/**
 * Entry ids that active share links of this workspace are limited to. Offline,
 * the list of the last successful request is used.
 */
export async function sharedProjectIds(): Promise<Set<string>> {
  const workspaceId = getCurrentWorkspaceId();
  if (!workspaceId) return new Set();
  const key = `shared_projects:${workspaceId}`;
  const { syncUrl, userToken, deviceToken } = useSyncStore.getState();
  const { profiles, activeProfileId } = useProfileStore.getState();
  const enterprise = profiles.find((p) => p.id === activeProfileId)?.mode === 'enterprise';
  const token = enterprise ? userToken : deviceToken;
  if (syncUrl && token) {
    try {
      const res = await fetch(`${syncUrl.replace(/\/+$/, '')}/share-links`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(5_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const { links } = (await res.json()) as { links: ShareLink[] };
      const ids = links
        .filter(
          (l) =>
            l.workspace_id === workspaceId &&
            l.parent_entity_id &&
            !l.revoked_at &&
            (!l.expires_at || new Date(l.expires_at) > new Date()),
        )
        .map((l) => l.parent_entity_id!);
      await setProfileSetting(key, JSON.stringify(ids));
      return new Set(ids);
    } catch (err) {
      console.warn('[share] could not read the share links:', err);
    }
  }
  return new Set(JSON.parse((await getProfileSetting(key)) || '[]') as string[]);
}

/** Is the project, or one above it, behind a share link? */
export async function isShared(projectId: string): Promise<boolean> {
  const shared = await sharedProjectIds();
  if (shared.size === 0) return false;
  return chainOf(await loadTree(), projectId).some((id) => shared.has(id));
}
