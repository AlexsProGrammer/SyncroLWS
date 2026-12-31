import type { Request, Response } from 'express';
import { Router } from 'express';
import { randomUUID } from 'crypto';
import fse from 'fs-extra';
import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import { and, count, desc, eq, sql } from 'drizzle-orm';
import type { AuthContext } from '@syncrohws/shared-types';
import { t, protectedProcedure } from '../trpc';
import { db } from '../db/client';
import { uploadSessions } from '../db/schema';
import { assertQuota, fileHolder, hashOfFile, holds, releaseFile, storeFile } from '../files';
import { diskUpload, stagingPath } from '../uploads';
import { asyncHandler } from '../http';

// ── Router ────────────────────────────────────────────────────────────────────
export const uploadRouter = Router();

/** Optional `workspace_id`: a multipart field on upload, a query parameter on delete. */
const workspaceSchema = z.string().min(1).max(120).optional();

uploadRouter.post(
  '/',
  diskUpload.single('file'),
  asyncHandler(async (req: Request, res: Response) => {
    if (!req.file) {
      res.status(400).json({ error: 'No file provided.' });
      return;
    }
    const { path, size, mimetype } = req.file;
    try {
      const workspaceId = workspaceSchema.parse(req.body?.workspace_id);
      const holder = await fileHolder(req.auth!, workspaceId);
      const result = await storeFile(holder, await hashOfFile(path), { path, size }, mimetype);
      res.status(result.deduplicated ? 200 : 201).json(result);
    } finally {
      await fse.remove(path);
    }
  }),
);

/** Removes the caller's reference; the content is deleted later if unused. */
uploadRouter.delete(
  '/:hash',
  asyncHandler(async (req: Request, res: Response) => {
    const hash = String(req.params['hash']);
    const workspaceId = workspaceSchema.parse(req.query['workspace_id']);
    if (!(await releaseFile(req.auth!, workspaceId, hash))) {
      res.status(404).json({ error: 'File not found.' });
      return;
    }
    res.json({ hash, deleted: true, reference_count: 0 });
  }),
);

// ── Chunked upload ────────────────────────────────────────────────────────────
//
//   1. upload.initChunked     declare the file; returns a session and the
//                             pieces the server already has.
//   2. upload.pushChunk       one base64 piece, written at its position, so
//                             order and repeats do not matter.
//   3. upload.finalizeChunked check the SHA-256 and store the file.
//
// Clients before 0.9.0 send no `session_id` and no `chunk_size`; their session
// is found by the hash.

/** The piece size of all clients. Base64 of it must fit the request limit. */
export const DEFAULT_CHUNK_SIZE = 2 * 1024 * 1024;
const MAX_CHUNK_SIZE = 4 * 1024 * 1024;
const MAX_SESSIONS_PER_CALLER = 20;

const hashSchema = z.string().regex(/^[a-f0-9]{64}$/, 'hash must be a valid SHA-256 hex string');
const sessionSchema = z.string().uuid().optional();
const badRequest = (message: string) => new TRPCError({ code: 'BAD_REQUEST', message });

function callerOf(auth: AuthContext): string {
  return auth.kind === 'device' ? auth.deviceId : auth.kind === 'user' ? auth.userId : '';
}

/** The caller's own session, by id or (older clients) by content. */
async function session(auth: AuthContext, hash: string, sessionId: string | undefined) {
  const [row] = await db
    .select()
    .from(uploadSessions)
    .where(
      and(
        eq(uploadSessions.caller, callerOf(auth)),
        eq(uploadSessions.hash, hash),
        sessionId ? eq(uploadSessions.id, sessionId) : undefined,
      ),
    )
    .orderBy(desc(uploadSessions.created_at))
    .limit(1);
  if (!row) throw badRequest('Upload session not found. Call upload.initChunked first.');
  return row;
}

async function discard(id: string): Promise<void> {
  await db.delete(uploadSessions).where(eq(uploadSessions.id, id));
  await fse.remove(stagingPath(id));
}

const initChunkedProcedure = protectedProcedure
  .input(
    z.object({
      hash: hashSchema,
      total_size: z.number().int().nonnegative(),
      mime_type: z.string().min(1).max(200),
      chunk_count: z.number().int().positive(),
      chunk_size: z.number().int().positive().max(MAX_CHUNK_SIZE).default(DEFAULT_CHUNK_SIZE),
      workspace_id: workspaceSchema,
    }),
  )
  .mutation(async ({ ctx, input }) => {
    const { hash, total_size, chunk_size } = input;
    if (input.chunk_count !== Math.max(1, Math.ceil(total_size / chunk_size))) {
      throw badRequest('chunk_count does not match total_size and chunk_size.');
    }
    const holder = await fileHolder(ctx.auth, input.workspace_id);
    // Nothing to send if this holder has the file already.
    if (await holds(holder, hash)) {
      return { staging_id: hash, exists: true, session_id: null, received: [] as number[], ready: true };
    }
    await assertQuota(holder, total_size);

    const caller = callerOf(ctx.auth);
    const workspace_id = input.workspace_id ?? '';
    const [open] = await db
      .select()
      .from(uploadSessions)
      .where(
        and(
          eq(uploadSessions.caller, caller),
          eq(uploadSessions.hash, hash),
          eq(uploadSessions.workspace_id, workspace_id),
          eq(uploadSessions.total_size, total_size),
          eq(uploadSessions.chunk_size, chunk_size),
        ),
      )
      .limit(1);
    // Continue where the last attempt stopped.
    if (open && (await fse.pathExists(stagingPath(open.id)))) {
      return { staging_id: hash, session_id: open.id, received: open.received, ready: true };
    }
    if (open) await discard(open.id);

    const [sessions] = await db
      .select({ n: count() })
      .from(uploadSessions)
      .where(eq(uploadSessions.caller, caller));
    if ((sessions?.n ?? 0) >= MAX_SESSIONS_PER_CALLER) {
      throw new TRPCError({ code: 'TOO_MANY_REQUESTS', message: 'Too many unfinished uploads.' });
    }

    const id = randomUUID();
    await fse.ensureFile(stagingPath(id));
    await db.insert(uploadSessions).values({
      id,
      caller,
      workspace_id,
      hash,
      total_size,
      chunk_size,
      chunk_count: input.chunk_count,
      mime_type: input.mime_type,
    });
    return { staging_id: hash, session_id: id, received: [] as number[], ready: true };
  });

const pushChunkProcedure = protectedProcedure
  .input(
    z.object({
      hash: hashSchema,
      session_id: sessionSchema,
      chunk_index: z.number().int().min(0),
      /** Base64-encoded binary payload for this chunk. */
      data: z.string().max(Math.ceil(MAX_CHUNK_SIZE / 3) * 4),
    }),
  )
  .mutation(async ({ ctx, input }) => {
    const row = await session(ctx.auth, input.hash, input.session_id);
    const index = input.chunk_index;
    if (index >= row.chunk_count) throw badRequest('chunk_index is out of range.');
    const bytes = Buffer.from(input.data, 'base64');
    const position = index * row.chunk_size;
    if (bytes.length !== Math.min(row.chunk_size, row.total_size - position)) {
      throw badRequest('The piece does not have the declared size.');
    }
    const file = await fse.open(stagingPath(row.id), 'r+');
    try {
      await fse.write(file, bytes, 0, bytes.length, position);
    } finally {
      await fse.close(file);
    }
    await db
      .update(uploadSessions)
      .set({
        received: sql`CASE WHEN ${index} = ANY(${uploadSessions.received})
          THEN ${uploadSessions.received} ELSE array_append(${uploadSessions.received}, ${index}::int) END`,
      })
      .where(eq(uploadSessions.id, row.id));
    return { chunk_index: index, received: true };
  });

const finalizeChunkedProcedure = protectedProcedure
  .input(z.object({ hash: hashSchema, session_id: sessionSchema, workspace_id: workspaceSchema }))
  .mutation(async ({ ctx, input }) => {
    const row = await session(ctx.auth, input.hash, input.session_id);
    const holder = await fileHolder(ctx.auth, input.workspace_id);
    const filePath = stagingPath(row.id);
    if (row.received.length !== row.chunk_count) {
      // Kept, so that the missing pieces can still be sent.
      throw badRequest('The upload is incomplete.');
    }
    if (!(await fse.pathExists(filePath))) {
      await discard(row.id);
      throw badRequest('The upload was lost. Start again.');
    }
    if ((await hashOfFile(filePath)) !== input.hash) {
      await discard(row.id);
      throw badRequest('SHA-256 signature mismatch — assembled file is corrupt.');
    }
    const source = { path: filePath, size: row.total_size };
    const result = await storeFile(holder, input.hash, source, row.mime_type);
    await discard(row.id);
    return result;
  });

export const uploadTrpcRouter = t.router({
  initChunked: initChunkedProcedure,
  pushChunk: pushChunkProcedure,
  finalizeChunked: finalizeChunkedProcedure,
});
