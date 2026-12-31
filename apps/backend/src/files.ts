/**
 * Content-addressed files and who holds them.
 *
 * The content is stored once; every holder (workspace + profile) has a row in
 * `file_refs`. Removing a file removes only the caller's reference. A later job
 * deletes files whose last reference was removed.
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import type { Request, Response } from 'express';
import { TRPCError } from '@trpc/server';
import { and, eq, inArray, isNotNull, lt, notExists, or, sql } from 'drizzle-orm';
import type { AuthContext } from '@syncrohws/shared-types';
import { db } from './db/client';
import { fileRefs, files, workspaceMembers } from './db/schema';
import { env } from './config/env';
import { assertWorkspaceAccess, requireSyncScope } from './access';
import { minioPath, putFile, readFileStream, removeFile } from './storage';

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

/** Does this holder have the file already? */
export async function holds(holder: FileHolder, hash: string): Promise<boolean> {
  const rows = await db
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
  return rows.length > 0;
}

/**
 * Store a file for a holder. `deduplicated` only reports whether this holder had
 * it already, so nobody learns which files others have.
 */
export async function storeFile(
  holder: FileHolder,
  hash: string,
  source: Buffer | { path: string; size: number },
  mimeType: string,
): Promise<{ hash: string; minio_path: string; deduplicated: boolean; reference_count: number }> {
  const deduplicated = await holds(holder, hash);
  // Written even if someone else already stored it: the answer then takes
  // equally long, and the content is identical.
  const size = Buffer.isBuffer(source) ? source.length : source.size;
  if (!deduplicated) {
    await assertQuota(holder, size);
    const data = Buffer.isBuffer(source) ? source : createReadStream(source.path);
    await putFile(hash, data, size, mimeType);
  }

  await db.transaction(async (tx) => {
    await tx
      .insert(files)
      .values({ hash, minio_path: minioPath(hash), mime_type: mimeType, size_bytes: size })
      .onConflictDoUpdate({ target: files.hash, set: { orphaned_at: null } });
    await tx.insert(fileRefs).values({ hash, ...holder }).onConflictDoNothing();
  });
  return { hash, minio_path: minioPath(hash), deduplicated, reference_count: 1 };
}

/** The SHA-256 of a file, read in pieces. */
export async function hashOfFile(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(filePath), hash);
  return hash.digest('hex');
}

/** Refuse a file that is too large, alone or together with the workspace's files. */
export async function assertQuota(holder: FileHolder, size: number): Promise<void> {
  if (size > env.MAX_FILE_BYTES) {
    throw new TRPCError({ code: 'PAYLOAD_TOO_LARGE', message: 'This file is too large.' });
  }
  // Without a workspace (older clients), the limit counts per profile.
  const [used] = await db
    .select({ bytes: sql<string>`coalesce(sum(${files.size_bytes}), 0)` })
    .from(fileRefs)
    .innerJoin(files, eq(files.hash, fileRefs.hash))
    .where(
      holder.workspace_id
        ? eq(fileRefs.workspace_id, holder.workspace_id)
        : and(eq(fileRefs.workspace_id, ''), eq(fileRefs.profile_id, holder.profile_id)),
    );
  if (Number(used?.bytes ?? 0) + size > env.MAX_WORKSPACE_BYTES) {
    throw new TRPCError({ code: 'PAYLOAD_TOO_LARGE', message: 'The storage limit is reached.' });
  }
}

/**
 * May the caller read this file? A device: a reference of its profile, or of a
 * team workspace its user belongs to. A user: the same, without the profile.
 */
export async function canReadFile(auth: AuthContext, hash: string): Promise<boolean> {
  const scope = requireSyncScope(auth);
  const memberOf = db
    .select({ id: workspaceMembers.workspace_id })
    .from(workspaceMembers)
    .where(eq(workspaceMembers.user_id, scope.userId));
  const own =
    scope.mode === 'device'
      ? eq(fileRefs.profile_id, scope.profileId)
      : eq(fileRefs.profile_id, `user:${scope.userId}`);
  const [row] = await db
    .select({ hash: fileRefs.hash })
    .from(fileRefs)
    .where(and(eq(fileRefs.hash, hash), or(own, inArray(fileRefs.workspace_id, memberOf))))
    .limit(1);
  return !!row;
}

/** One `Range: bytes=a-b` of a file of `size` bytes; null if there is none. */
function parseRange(header: string | undefined, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header ?? '');
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return { start, end, valid: start <= end && start < size };
}

/** Stream a stored file as a download, whole or the requested part. */
export async function sendFile(req: Request, res: Response, hash: string, name: string) {
  const [file] = await db.select().from(files).where(eq(files.hash, hash)).limit(1);
  if (!file) {
    res.status(404).json({ error: 'File not found.' });
    return;
  }
  const size = file.size_bytes;
  const range = parseRange(req.header('range'), size);
  if (range && !range.valid) {
    res.status(416).setHeader('Content-Range', `bytes */${size}`).end();
    return;
  }
  const stream = await readFileStream(hash, range ?? undefined);
  res.attachment(name || hash);
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Length', String(range ? range.end - range.start + 1 : size));
  if (range) res.status(206).setHeader('Content-Range', `bytes ${range.start}-${range.end}/${size}`);
  await pipeline(stream, res);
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
