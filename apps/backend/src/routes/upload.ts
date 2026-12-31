import type { Request, Response } from 'express';
import { Router } from 'express';
import multer from 'multer';
import { createHash } from 'crypto';
import path from 'path';
import fse from 'fs-extra';
import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import type { AuthContext } from '@syncrohws/shared-types';
import { t, protectedProcedure } from '../trpc';
import { fileHolder, releaseFile, storeFile } from '../files';
import { asyncHandler } from '../http';

// ── multer v2 (memory storage so we can hash before writing) ──────────────────
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 100 * 1024 * 1024 }, // 100 MB
});

// ── Router ────────────────────────────────────────────────────────────────────
export const uploadRouter = Router();

/** Optional `workspace_id`: a multipart field on upload, a query parameter on delete. */
const workspaceSchema = z.string().min(1).max(120).optional();

uploadRouter.post(
  '/',
  upload.single('file'),
  asyncHandler(async (req: Request, res: Response) => {
    if (!req.file) {
      res.status(400).json({ error: 'No file provided.' });
      return;
    }
    const workspaceId = workspaceSchema.parse(req.body?.workspace_id);
    const holder = await fileHolder(req.auth!, workspaceId);
    const hash = createHash('sha256').update(req.file.buffer).digest('hex');
    const result = await storeFile(holder, hash, req.file.buffer, req.file.mimetype);
    res.status(result.deduplicated ? 200 : 201).json(result);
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

// ── Chunked upload tRPC procedures (Phase 4) ──────────────────────────────────
//
// Three-step protocol:
//   1. upload.initChunked  — declare the file (hash + size + chunk count).
//   2. upload.pushChunk    — stream each base64-encoded slice (0-indexed).
//   3. upload.finalizeChunked — verify SHA-256, push to MinIO, update DB.
//
// DSGVO: staging files under /tmp/syncro_staging/ are deleted immediately
// after finalization (or on hash mismatch) — no residual data left on disk.

const STAGING_DIR = path.join('/tmp', 'syncro_staging');

/** SHA-256 hex guard — also prevents path traversal via the hash parameter. */
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;

interface ChunkMeta {
  total_size: number;
  received_size: number;
  mime_type: string;
  chunk_count: number;
  received_indices: Set<number>;
}

/** In-flight chunked uploads, keyed by caller and content hash. */
const chunkStore = new Map<string, ChunkMeta>();

/**
 * One upload per caller and content. Without the caller in the key, anyone who
 * knows a hash could overwrite or finish someone else's upload.
 */
function uploadKey(auth: AuthContext, hash: string): string {
  const caller = auth.kind === 'device' ? auth.deviceId : auth.kind === 'user' ? auth.userId : '';
  return `${caller}_${hash}`;
}

function stagingFilePath(key: string): string {
  return path.join(STAGING_DIR, key);
}

const hashSchema = z.string().regex(SHA256_HEX_RE, 'hash must be a valid SHA-256 hex string');

// ── Step 4.1 / 4.2 — upload.initChunked ──────────────────────────────────────
const initChunkedProcedure = protectedProcedure
  .input(
    z.object({
      hash: hashSchema,
      total_size: z.number().int().positive(),
      mime_type: z.string().min(1),
      chunk_count: z.number().int().positive(),
    }),
  )
  .mutation(async ({ ctx, input }) => {
    const key = uploadKey(ctx.auth, input.hash);
    await fse.ensureDir(STAGING_DIR);
    // Remove any stale staging file from a previous failed attempt.
    await fse.remove(stagingFilePath(key));
    chunkStore.set(key, {
      total_size: input.total_size,
      received_size: 0,
      mime_type: input.mime_type,
      chunk_count: input.chunk_count,
      received_indices: new Set(),
    });
    return { staging_id: input.hash, ready: true };
  });

// ── Step 4.1 / 4.3 — upload.pushChunk ────────────────────────────────────────
const pushChunkProcedure = protectedProcedure
  .input(
    z.object({
      hash: hashSchema,
      chunk_index: z.number().int().min(0),
      /** Base64-encoded binary payload for this chunk. */
      data: z.string().min(1),
    }),
  )
  .mutation(async ({ ctx, input }) => {
    const key = uploadKey(ctx.auth, input.hash);
    const meta = chunkStore.get(key);
    if (!meta) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'Upload session not found. Call upload.initChunked first.',
      });
    }
    if (input.chunk_index >= meta.chunk_count) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: `chunk_index ${input.chunk_index} exceeds declared chunk_count ${meta.chunk_count}.`,
      });
    }
    const bytes = Buffer.from(input.data, 'base64');
    if (meta.received_size + bytes.length > meta.total_size) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'More data than declared.' });
    }
    meta.received_size += bytes.length;
    await fse.appendFile(stagingFilePath(key), bytes);
    meta.received_indices.add(input.chunk_index);
    return { chunk_index: input.chunk_index, received: true };
  });

// ── Step 4.1 / 4.4 — upload.finalizeChunked ──────────────────────────────────
const finalizeChunkedProcedure = protectedProcedure
  .input(z.object({ hash: hashSchema, workspace_id: z.string().min(1).max(120).optional() }))
  .mutation(async ({ ctx, input }) => {
    const key = uploadKey(ctx.auth, input.hash);
    const meta = chunkStore.get(key);
    if (!meta) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'Upload session not found.' });
    }
    const holder = await fileHolder(ctx.auth, input.workspace_id);
    const filePath = stagingFilePath(key);

    let fileBuffer: Buffer;
    try {
      fileBuffer = await fse.readFile(filePath);
    } catch {
      chunkStore.delete(key);
      throw new TRPCError({
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Staging file missing — upload may be incomplete.',
      });
    }

    if (createHash('sha256').update(fileBuffer).digest('hex') !== input.hash) {
      await fse.remove(filePath);
      chunkStore.delete(key);
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'SHA-256 signature mismatch — assembled file is corrupt.',
      });
    }

    const result = await storeFile(holder, input.hash, fileBuffer, meta.mime_type);
    await fse.remove(filePath);
    chunkStore.delete(key);
    return result;
  });

// ── tRPC router export ────────────────────────────────────────────────────────
export const uploadTrpcRouter = t.router({
  initChunked: initChunkedProcedure,
  pushChunk: pushChunkProcedure,
  finalizeChunked: finalizeChunkedProcedure,
});
