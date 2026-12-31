/**
 * All access checks in one place.
 *
 * There are two kinds of callers. **Devices** (personal mode) may only reach
 * rows with their `profile_id`. **Users** (team mode) may only reach
 * workspaces in which they are members.
 */
import { TRPCError } from '@trpc/server';
import { and, eq, type AnyColumn, type SQL } from 'drizzle-orm';
import type { AuthContext } from '@syncrohws/shared-types';
import { db } from './db/client';
import { workspaceMembers, workspaces } from './db/schema';

export type SyncScope =
  | { mode: 'device'; profileId: string; userId: string; deviceId: string }
  | { mode: 'user'; userId: string; deviceId: null };

export type WorkspaceRole = 'owner' | 'editor' | 'viewer';

export function requireSyncScope(auth: AuthContext): SyncScope {
  if (auth.kind === 'device') {
    return { mode: 'device', profileId: auth.profileId, userId: auth.userId, deviceId: auth.deviceId };
  }
  if (auth.kind === 'user' && auth.scope === 'full') {
    return { mode: 'user', userId: auth.userId, deviceId: null };
  }
  throw new TRPCError({
    code: 'FORBIDDEN',
    message: 'sync.* requires a device token or full-scope user token',
  });
}

/** The user's role in the workspace, or null if not a member. */
export async function workspaceRole(
  workspaceId: string,
  userId: string,
): Promise<WorkspaceRole | null> {
  const [row] = await db
    .select({ role: workspaceMembers.role })
    .from(workspaceMembers)
    .where(
      and(eq(workspaceMembers.workspace_id, workspaceId), eq(workspaceMembers.user_id, userId)),
    )
    .limit(1);
  const role = row?.role;
  return role === 'owner' || role === 'editor' || role === 'viewer' ? role : null;
}

async function teamWorkspace(workspaceId: string) {
  const rows = await db
    .select({ id: workspaces.id, deleted_at: workspaces.deleted_at })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  return rows[0] ?? null;
}

const notAMember = () =>
  new TRPCError({ code: 'FORBIDDEN', message: 'Not a member of this workspace.' });

/**
 * May the caller use this workspace for sync and files?
 *
 * Org admins keep implicit access for sync: on their first login no
 * `workspace_members` rows exist yet. This does not extend to share links.
 * A device may use any workspace id for its own rows, but writing into a team
 * workspace needs a membership, or it could plant rows there.
 */
export async function assertWorkspaceAccess(
  auth: AuthContext,
  scope: SyncScope,
  workspaceId: string,
  mode: 'read' | 'write',
): Promise<void> {
  const team = mode === 'write' ? await teamWorkspace(workspaceId) : null;
  if (team?.deleted_at) {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'This workspace was deleted.' });
  }
  if (scope.mode === 'user') {
    if (auth.kind === 'user' && auth.orgRole === 'admin') return;
  } else if (mode === 'read' || !team) {
    return;
  }
  const role = await workspaceRole(workspaceId, scope.userId);
  if (!role) throw notAMember();
  if (mode === 'write' && role === 'viewer') {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Viewer role cannot push changes.' });
  }
}

/** SQL condition limiting a synced table to what the caller may reach. */
export function scopeFilter(
  scope: SyncScope,
  table: { workspace_id: AnyColumn; profile_id: AnyColumn },
  workspaceId: string,
): SQL {
  const inWorkspace = eq(table.workspace_id, workspaceId);
  if (scope.mode === 'user') return inWorkspace;
  return and(inWorkspace, eq(table.profile_id, scope.profileId))!;
}

/** The same rule as {@link scopeFilter}, for a row that was already loaded. */
export function inScope(
  scope: SyncScope,
  row: { workspace_id: string; profile_id: string },
  workspaceId: string,
): boolean {
  return (
    row.workspace_id === workspaceId &&
    (scope.mode === 'user' || row.profile_id === scope.profileId)
  );
}

/**
 * Share links publish data to people without an account. Devices: only their
 * own profile. Users: only the workspace role `owner`.
 */
export async function canManageShares(
  auth: AuthContext,
  workspaceId: string,
  profileId: string,
): Promise<boolean> {
  if (auth.kind === 'device') return auth.profileId === profileId;
  if (auth.kind === 'user' && auth.scope === 'full') {
    return (await workspaceRole(workspaceId, auth.userId)) === 'owner';
  }
  return false;
}
