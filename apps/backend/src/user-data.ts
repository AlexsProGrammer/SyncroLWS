/**
 * Export and deletion of one user's data (GDPR articles 15, 17 and 20).
 *
 * A user's data are: the account, devices and memberships, the rows of their
 * device profiles, and the workspaces only they are a member of. Content of
 * workspaces shared with others belongs to the team and stays.
 */
import { and, eq, inArray, ne, notInArray, or, sql, type AnyColumn, type SQL } from 'drizzle-orm';
import { db } from './db/client';
import {
  auditLog,
  baseEntities,
  devices,
  entityAspects,
  entityRelations,
  fileRefs,
  files,
  shareLinks,
  tombstones,
  profileWorkspaces,
  profiles,
  workspaceTools,
  users,
  workspaceMembers,
  workspaces,
} from './db/schema';
import { collectOrphanedFiles, markOrphans } from './files';

const SYNCED = {
  entities: baseEntities,
  aspects: entityAspects,
  relations: entityRelations,
  tools: workspaceTools,
  tombstones,
} as const;
type SyncedTable = (typeof SYNCED)[keyof typeof SYNCED];

async function footprint(userId: string) {
  const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!user) throw new Error('No such user.');

  const userDevices = await db.select().from(devices).where(eq(devices.user_id, userId));
  const claimed = await db.select().from(profiles).where(eq(profiles.user_id, userId));
  const profileIds = [...new Set([...userDevices.map((d) => d.profile_id), ...claimed.map((p) => p.id)])];
  // A profile that someone else also paired is not this user's alone.
  const others = profileIds.length
    ? await db
        .select({ profile_id: devices.profile_id })
        .from(devices)
        .where(and(inArray(devices.profile_id, profileIds), ne(devices.user_id, userId)))
    : [];
  const ownProfiles = profileIds.filter((p) => !others.some((o) => o.profile_id === p));

  const memberships = await db
    .select()
    .from(workspaceMembers)
    .where(eq(workspaceMembers.user_id, userId));
  const owned = await db.select().from(workspaces).where(eq(workspaces.owner_user_id, userId));
  const ids = [...new Set([...owned.map((w) => w.id), ...memberships.map((m) => m.workspace_id)])];
  const shared = ids.length
    ? (
        await db
          .select({ id: workspaceMembers.workspace_id })
          .from(workspaceMembers)
          .where(and(inArray(workspaceMembers.workspace_id, ids), ne(workspaceMembers.user_id, userId)))
      ).map((r) => r.id)
    : [];
  const soleWorkspaces = ids.filter((id) => !shared.includes(id));
  const sharedOwned = owned.filter((w) => shared.includes(w.id));

  /** Rows of a table (with workspace and profile columns) that are the user's. */
  const mine = (table: { workspace_id: AnyColumn; profile_id: AnyColumn }) => {
    const conditions: (SQL | undefined)[] = [];
    if (soleWorkspaces.length) conditions.push(inArray(table.workspace_id, soleWorkspaces));
    if (ownProfiles.length) {
      conditions.push(
        and(
          inArray(table.profile_id, ownProfiles),
          shared.length ? notInArray(table.workspace_id, shared) : undefined,
        ),
      );
    }
    return conditions.length ? or(...conditions)! : sql`FALSE`;
  };

  return { user, userDevices, ownProfiles, memberships, owned, soleWorkspaces, sharedOwned, mine };
}

/** Everything stored about the user. File contents are read separately, by hash. */
export async function collectUserData(userId: string) {
  const f = await footprint(userId);
  const { password_hash: _password, ...account } = f.user;
  const rows: Record<string, unknown[]> = {};
  for (const [name, table] of Object.entries(SYNCED)) {
    rows[name] = await db.select().from(table as SyncedTable).where(f.mine(table));
  }
  const refs = await db
    .select()
    .from(fileRefs)
    .where(or(f.mine(fileRefs), eq(fileRefs.profile_id, `user:${userId}`)));
  const hashes = [...new Set(refs.map((r) => r.hash))];
  const storedFiles = hashes.length
    ? await db.select().from(files).where(inArray(files.hash, hashes))
    : [];
  const links = (await db.select().from(shareLinks))
    .filter(
      (l) =>
        l.created_by_user_id === userId ||
        f.soleWorkspaces.includes(l.workspace_id) ||
        f.ownProfiles.includes(l.profile_id),
    )
    .map(({ token_hash: _token, ...link }) => link);

  return {
    exported_at: new Date().toISOString(),
    user: account,
    devices: f.userDevices.map(({ token_hash: _a, previous_token_hash: _b, ...d }) => d),
    memberships: f.memberships,
    workspaces: f.owned,
    profiles: await db.select().from(profiles).where(eq(profiles.user_id, userId)),
    profile_workspaces: f.ownProfiles.length
      ? await db
          .select()
          .from(profileWorkspaces)
          .where(inArray(profileWorkspaces.profile_id, f.ownProfiles))
      : [],
    ...rows,
    files: storedFiles,
    share_links: links,
    audit_log: await db
      .select()
      .from(auditLog)
      .where(or(eq(auditLog.actor_user_id, userId), eq(auditLog.target_id, userId))),
  };
}

/**
 * Delete a user. Workspaces that have other members need a new owner first:
 * `newOwners` maps workspace id to the id of a member.
 */
export async function deleteUser(
  userId: string,
  newOwners: Record<string, string> = {},
): Promise<void> {
  const f = await footprint(userId);
  const { email } = f.user;

  if (f.user.org_role === 'admin') {
    const admins = await db.select({ id: users.id }).from(users).where(eq(users.org_role, 'admin'));
    if (admins.length <= 1) throw new Error('Cannot delete the last admin.');
  }
  for (const workspace of f.sharedOwned) {
    const owner = newOwners[workspace.id];
    const [member] = owner
      ? await db
          .select({ user_id: workspaceMembers.user_id })
          .from(workspaceMembers)
          .where(
            and(eq(workspaceMembers.workspace_id, workspace.id), eq(workspaceMembers.user_id, owner)),
          )
      : [];
    if (!member || owner === userId) {
      throw new Error(
        `Workspace "${workspace.name}" (${workspace.id}) has other members. Name one of them as new owner.`,
      );
    }
  }

  await db.transaction(async (tx) => {
    for (const workspace of f.sharedOwned) {
      const owner = newOwners[workspace.id]!;
      await tx.update(workspaces).set({ owner_user_id: owner }).where(eq(workspaces.id, workspace.id));
      await tx
        .update(workspaceMembers)
        .set({ role: 'owner' })
        .where(
          and(eq(workspaceMembers.workspace_id, workspace.id), eq(workspaceMembers.user_id, owner)),
        );
    }

    for (const table of Object.values(SYNCED) as SyncedTable[]) {
      await tx.delete(table).where(f.mine(table));
    }
    const refs = await tx
      .delete(fileRefs)
      .where(or(f.mine(fileRefs), eq(fileRefs.profile_id, `user:${userId}`)))
      .returning({ hash: fileRefs.hash });
    await markOrphans(tx, [...new Set(refs.map((r) => r.hash))]);

    const linkConditions = [
      f.soleWorkspaces.length ? inArray(shareLinks.workspace_id, f.soleWorkspaces) : undefined,
      f.ownProfiles.length ? inArray(shareLinks.profile_id, f.ownProfiles) : undefined,
    ];
    if (linkConditions.some(Boolean)) await tx.delete(shareLinks).where(or(...linkConditions));
    await tx
      .update(shareLinks)
      .set({ created_by_user_id: null, created_by_device_id: null, revoked_at: new Date() })
      .where(eq(shareLinks.created_by_user_id, userId));

    // Keep the log entries, without anything that points to the person.
    const deviceIds = f.userDevices.map((d) => d.id);
    await tx
      .update(auditLog)
      .set({ actor_user_id: null, actor_device_id: null, ip_addr: null, payload: {} })
      .where(
        or(
          eq(auditLog.actor_user_id, userId),
          eq(auditLog.target_id, userId),
          sql`lower(${auditLog.payload}->>'email') = lower(${email})`,
        ),
      );
    if (deviceIds.length) {
      await tx.update(auditLog).set({ target_id: null, payload: {} }).where(inArray(auditLog.target_id, deviceIds));
      for (const table of Object.values(SYNCED) as SyncedTable[]) {
        await tx
          .update(table)
          .set({ last_modified_by_device: null })
          .where(inArray(table.last_modified_by_device, deviceIds));
      }
    }
    await tx.update(auditLog).set({ target_id: null }).where(eq(auditLog.target_id, userId));

    await tx.update(workspaceMembers).set({ invited_by: null }).where(eq(workspaceMembers.invited_by, userId));
    await tx.update(users).set({ created_by: null }).where(eq(users.created_by, userId));

    if (f.soleWorkspaces.length) {
      await tx.delete(workspaces).where(inArray(workspaces.id, f.soleWorkspaces));
    }
    // Devices and memberships follow through their foreign keys.
    await tx.delete(users).where(eq(users.id, userId));
  });

  await collectOrphanedFiles(0);
}
