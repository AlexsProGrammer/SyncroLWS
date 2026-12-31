/**
 * Content-addressed files and who holds them.
 *
 * The content is stored once; every holder (workspace + profile) has a row in
 * `file_refs`. Removing a file removes only the caller's reference. A later job
 * deletes files whose last reference was removed.
 */
import { TRPCError } from '@trpc/server';
import { and, eq, inArray, isNotNull, lt, notExists, sql } from 'drizzle-orm';
import type { AuthContext } from '@syncrohws/shared-types';
import { db } from './db/client';
import { fileRefs, files } from './db/schema';
import { assertWorkspaceAccess, requireSyncScope } from './access';
import { minioPath, putFile, removeFile } from './storage';

export interface FileHolder {
  workspace_id: string;
  profile_id: string;
}

/**
 * The reference the caller writes. Clients before 0.6.0 send no workspace; their
 * references have the workspace ''. Team users without a workspace are kept
 * apart from each other by their user id.
 */
export async function fileHolder(
  auth: AuthContext,
  workspaceId: string | undefined,
): Promise<FileHolder> {
  const scope = requireSyncScope(auth);
  if (workspaceId) await assertWorkspaceAccess(auth, scope, workspaceId, 'write');
  if (scope.mode === 'device') {
    return { workspace_id: workspaceId ?? '', profile_id: scope.profileId };
  }
  return {
    workspace_id: workspaceId ?? '',
    profile_id: workspaceId ? 'enterprise' : `user:${scope.userId}`,
  };
}

/**
 * Store a file for a holder. `deduplicated` only reports whether this holder had
 * it already, so nobody learns which files others have.
 */
export async function storeFile(
  holder: FileHolder,
  hash: string,
  data: Buffer,
  mimeType: string,
): Promise<{ hash: string; minio_path: string; deduplicated: boolean; reference_count: number }> {
  const held = await db
    .select({ hash: fileRefs.hash })
    .from(fileRefs)
    .where(
      and(
        eq(fileRefs.hash, hash),
        eq(fileRefs.workspace_id, holder.workspace_id),
        eq(fileRefs.profile_id, holder.profile_id),
      ),
    )
    .limit(1);
  const deduplicated = held.length > 0;
  // Written even if someone else already stored it: the answer then takes
  // equally long, and the content is identical.
  if (!deduplicated) await putFile(hash, data, mimeType);

  await db.transaction(async (tx) => {
    await tx
      .insert(files)
      .values({ hash, minio_path: minioPath(hash), mime_type: mimeType, size_bytes: data.length })
      .onConflictDoUpdate({ target: files.hash, set: { orphaned_at: null } });
    await tx.insert(fileRefs).values({ hash, ...holder }).onConflictDoNothing();
  });
  return { hash, minio_path: minioPath(hash), deduplicated, reference_count: 1 };
}

/**
 * Remove the caller's reference. Without a workspace, a device removes all
 * references of its profile. Returns false if the caller held none.
 */
export async function releaseFile(
  auth: AuthContext,
  workspaceId: string | undefined,
  hash: string,
): Promise<boolean> {
  const holder = await fileHolder(auth, workspaceId);
  if (!holder.profile_id) throw new TRPCError({ code: 'FORBIDDEN' });
  const wholeProfile = auth.kind === 'device' && !workspaceId;
  return db.transaction(async (tx) => {
    const removed = await tx
      .delete(fileRefs)
      .where(
        and(
          eq(fileRefs.hash, hash),
          eq(fileRefs.profile_id, holder.profile_id),
          wholeProfile ? undefined : eq(fileRefs.workspace_id, holder.workspace_id),
        ),
      )
      .returning({ hash: fileRefs.hash });
    if (removed.length === 0) return false;
    await markOrphans(tx, [hash]);
    return true;
  });
}

type Executor = Pick<typeof db, 'update' | 'select'>;

/** Mark those of the files that no longer have any reference. */
export async function markOrphans(executor: Executor, hashes: string[]): Promise<void> {
  if (hashes.length === 0) return;
  await executor
    .update(files)
    .set({ orphaned_at: new Date() })
    .where(
      and(
        inArray(files.hash, hashes),
        notExists(
          executor.select({ one: sql`1` }).from(fileRefs).where(eq(fileRefs.hash, files.hash)),
        ),
      ),
    );
}

/**
 * Delete files whose last reference was removed at least `minAgeMs` ago. Files
 * that never had a reference are kept: their use is unknown.
 */
export async function collectOrphanedFiles(minAgeMs = 24 * 60 * 60 * 1000): Promise<number> {
  const unused = and(
    isNotNull(files.orphaned_at),
    lt(files.orphaned_at, new Date(Date.now() - minAgeMs + 1)),
    notExists(db.select({ one: sql`1` }).from(fileRefs).where(eq(fileRefs.hash, files.hash))),
  );
  const candidates = await db.select({ hash: files.hash }).from(files).where(unused);
  let removed = 0;
  for (const { hash } of candidates) {
    await db.transaction(async (tx) => {
      // Locks the row, so an upload of the same content waits and stores it again.
      const [gone] = await tx
        .delete(files)
        .where(and(eq(files.hash, hash), unused))
        .returning({ hash: files.hash });
      if (!gone) return;
      await removeFile(hash);
      removed += 1;
    });
  }
  return removed;
}
