/**
 * Phase M — token-gated client portal API.
 *
 * Endpoints (mounted under `/portal-api`):
 *   GET  /me            — resolve share token, return scope + permissions.
 *   GET  /data          — return all entities (cores + aspects + relations) under
 *                         the share's workspace, optionally filtered to a parent
 *                         project subtree if `share_links.parent_entity_id` is set.
 *   GET  /file/:hash    — stream a content-addressed file from MinIO.
 *   POST /upload        — multipart/form-data file upload (requires `can_upload`).
 *   POST /submit        — create a `note` entity scoped under the share's
 *                         project (requires `can_submit`).
 *
 * Auth: share JWT in `Authorization: Bearer <token>`.
 */
import type { Request, RequestHandler, Response } from 'express';
import { lockWorkspace, notifyWorkspace } from '../sync-notify';
import { Router } from 'express';
import { randomUUID } from 'crypto';
import fse from 'fs-extra';
import { and, eq, inArray, isNull, lt, lte, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/client';
import {
  baseEntities,
  entityAspects,
  entityRelations,
  fileRefs,
  shareLinks,
  workspaceMembers,
  type ShareLinkRow,
} from '../db/schema';
import { hashToken, parseBearer, verifyToken } from '../auth';
import { hashOfFile, sendFile, storeFile } from '../files';
import { diskUpload } from '../uploads';
import { filterPortalData } from '../portal-filter';
import { asyncHandler } from '../http';

/** Limits per share link, so that a public link cannot fill the server. */
export const PORTAL_LIMITS = {
  submissions: 100,
  uploads: 100,
  uploadBytes: 500 * 1024 * 1024,
};

// ── Token resolution ─────────────────────────────────────────────────────────

interface PortalAuth {
  share: ShareLinkRow;
}

async function resolveShareToken(req: Request): Promise<PortalAuth | null> {
  // Only the header: addresses end up in logs and browser histories.
  const token = parseBearer(req.header('authorization'));
  if (!token) return null;
  const decoded = verifyToken(token);
  if (!decoded || decoded.kind !== 'share') return null;

  const tokenHash = hashToken(token);
  const rows = await db
    .select()
    .from(shareLinks)
    .where(eq(shareLinks.id, decoded.sub))
    .limit(1);
  const row = rows[0];
  if (!row || row.revoked_at || row.token_hash !== tokenHash) return null;
  if (row.expires_at && row.expires_at.getTime() < Date.now()) return null;
  return { share: row };
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      portal?: PortalAuth;
    }
  }
}

const requireShare = asyncHandler(async (req, res, next) => {
  const auth = await resolveShareToken(req);
  if (!auth) {
    res.status(401).json({ error: 'Invalid or expired share link.' });
    return;
  }
  req.portal = auth;
  next();
});

/**
 * A link created by a team user covers the whole workspace. A link created by a
 * device, or before 0.6.0, covers only its profile.
 */
function isTeamShare(share: ShareLinkRow): boolean {
  return share.created_by_user_id !== null && share.created_by_device_id === null;
}

function shareFilter(
  share: ShareLinkRow,
  table: typeof baseEntities | typeof entityAspects | typeof entityRelations,
) {
  return and(
    eq(table.workspace_id, share.workspace_id),
    isTeamShare(share) ? undefined : eq(table.profile_id, share.profile_id),
  );
}

// ── Subtree resolution helpers ───────────────────────────────────────────────

/**
 * If the share is scoped to `parent_entity_id`, walk the `parent_id` graph
 * to collect every descendant entity id. Otherwise return null (= no filter,
 * full workspace visible).
 */
async function resolveVisibleEntityIds(share: ShareLinkRow): Promise<Set<string> | null> {
  if (!share.parent_entity_id) return null;
  const result = new Set<string>([share.parent_entity_id]);
  let frontier: string[] = [share.parent_entity_id];
  while (frontier.length > 0) {
    const rows = await db
      .select({ id: baseEntities.id })
      .from(baseEntities)
      .where(
        and(
          shareFilter(share, baseEntities),
          isNull(baseEntities.deleted_at),
          // Drizzle inArray over `parent_id` (uuid) — we use raw SQL to keep
          // this type-clean across versions.
          sql`${baseEntities.parent_id} = ANY(${frontier as unknown as string[]}::uuid[])`,
        ),
      );
    const next: string[] = [];
    for (const r of rows) {
      if (!result.has(r.id)) {
        result.add(r.id);
        next.push(r.id);
      }
    }
    frontier = next;
  }
  return result;
}

// ── Router ──────────────────────────────────────────────────────────────────

export const portalRouter = Router();

portalRouter.use(requireShare);

// GET /portal-api/me — no internal ids.
portalRouter.get('/me', (req: Request, res: Response): void => {
  const s = req.portal!.share;
  res.json({
    id: s.id,
    label: s.label,
    can_upload: !!s.can_upload,
    can_submit: !!s.can_submit,
    expires_at: s.expires_at,
  });
});

/** The rows inside a share's scope, filtered down to what it may show. */
async function shareData(share: ShareLinkRow) {
  const visibleIds = await resolveVisibleEntityIds(share);
  const cores = await db
    .select()
    .from(baseEntities)
    .where(and(shareFilter(share, baseEntities), isNull(baseEntities.deleted_at)));
  const aspects = await db
    .select()
    .from(entityAspects)
    .where(and(shareFilter(share, entityAspects), isNull(entityAspects.deleted_at)));
  const relations = await db
    .select()
    .from(entityRelations)
    .where(shareFilter(share, entityRelations));
  return filterPortalData(
    share,
    visibleIds ? cores.filter((c) => visibleIds.has(c.id)) : cores,
    aspects,
    relations,
  );
}

// GET /portal-api/data
portalRouter.get(
  '/data',
  asyncHandler(async (req: Request, res: Response) => {
    res.json(await shareData(req.portal!.share));
  }),
);

/**
 * Does the share's owner hold this file? An entry naming a hash is not enough:
 * anyone could write such an entry about someone else's file.
 */
async function shareHoldsFile(share: ShareLinkRow, hash: string): Promise<boolean> {
  let holders = eq(fileRefs.profile_id, share.profile_id);
  if (isTeamShare(share)) {
    const members = await db
      .select({ id: workspaceMembers.user_id })
      .from(workspaceMembers)
      .where(eq(workspaceMembers.workspace_id, share.workspace_id));
    holders = or(
      eq(fileRefs.workspace_id, share.workspace_id),
      inArray(fileRefs.profile_id, members.map((m) => `user:${m.id}`)),
    )!;
  }
  const rows = await db
    .select({ hash: fileRefs.hash })
    .from(fileRefs)
    .where(and(eq(fileRefs.hash, hash), holders))
    .limit(1);
  return rows.length > 0;
}

// GET /portal-api/file/:hash — streamed through the backend, so that the file
// storage needs no public port.
portalRouter.get(
  '/file/:hash',
  asyncHandler(async (req: Request, res: Response) => {
    const share = req.portal!.share;
    const hash = String(req.params['hash']);
    const { aspects } = await shareData(share);
    const attachment = aspects.find(
      (a) => a.aspect_type === 'file_attachment' && a.data['hash'] === hash,
    );
    if (!attachment || !(await shareHoldsFile(share, hash))) {
      res.status(404).json({ error: 'File not in scope.' });
      return;
    }
    const name = typeof attachment.data['name'] === 'string' ? attachment.data['name'] : hash;
    await sendFile(req, res, hash, name);
  }),
);

// POST /portal-api/upload  (requires can_upload)
const requireUpload: RequestHandler = (req, res, next) => {
  if (req.portal!.share.can_upload) return next();
  res.status(403).json({ error: 'Upload not permitted by share link.' });
};

portalRouter.post(
  '/upload',
  requireUpload,
  diskUpload.single('file'),
  asyncHandler(async (req: Request, res: Response) => {
    const share = req.portal!.share;
    if (!req.file) {
      res.status(400).json({ error: 'No file provided.' });
      return;
    }
    const { path, size, mimetype, originalname } = req.file;
    try {
      // Counted in one statement, so parallel requests cannot pass the limit.
      const [counted] = await db
        .update(shareLinks)
        .set({
          upload_count: sql`${shareLinks.upload_count} + 1`,
          upload_bytes: sql`${shareLinks.upload_bytes} + ${size}`,
        })
        .where(
          and(
            eq(shareLinks.id, share.id),
            lt(shareLinks.upload_count, PORTAL_LIMITS.uploads),
            lte(shareLinks.upload_bytes, PORTAL_LIMITS.uploadBytes - size),
          ),
        )
        .returning({ id: shareLinks.id });
      if (!counted) {
        res.status(429).json({ error: 'The upload limit of this link is reached.' });
        return;
      }
      const hash = await hashOfFile(path);
      const holder = { workspace_id: share.workspace_id, profile_id: share.profile_id };
      const { deduplicated } = await storeFile(holder, hash, { path, size }, mimetype);
      // multer reads the name as Latin-1; browsers send UTF-8.
      const name = Buffer.from(originalname, 'latin1').toString('utf8').slice(0, 200);
      const data = {
        hash,
        name,
        mime_type: mimetype,
        size_bytes: size,
        source: 'portal-upload',
      };
      const id = await addPortalEntry(share, name, 'files', 'file_attachment', data);
      res.status(deduplicated ? 200 : 201).json({
        id,
        hash,
        deduplicated,
        size_bytes: size,
        mime_type: mimetype,
        original_name: name,
      });
    } finally {
      await fse.remove(path);
    }
  }),
);

/** A new entry in the shared project, delivered to the owner by sync. */
async function addPortalEntry(
  share: ShareLinkRow,
  title: string,
  icon: string,
  aspect_type: 'note' | 'file_attachment',
  data: Record<string, unknown>,
  /** Runs first; false cancels. */
  allowed: (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => Promise<boolean> =
    async () => true,
): Promise<string | null> {
  const now = new Date();
  const coreId = randomUUID();
  const revision = sql<number>`nextval('sync_revision')`;
  // Team rows use the tag that sync uses for them.
  const profile_id = isTeamShare(share) ? 'enterprise' : share.profile_id;

  return db.transaction(async (tx) => {
    if (!(await allowed(tx))) return null;
    await lockWorkspace(tx, share.workspace_id);
    await tx.insert(baseEntities).values({
      id: coreId,
      profile_id,
      workspace_id: share.workspace_id,
      title,
      icon,
      parent_id: share.parent_entity_id ?? null,
      created_at: now,
      updated_at: now,
      revision,
    });
    const [aspect] = await tx
      .insert(entityAspects)
      .values({
        id: randomUUID(),
        entity_id: coreId,
        profile_id,
        workspace_id: share.workspace_id,
        aspect_type,
        data,
        created_at: now,
        updated_at: now,
        revision,
      })
      .returning({ revision: entityAspects.revision });
    await notifyWorkspace(tx, {
      workspace_id: share.workspace_id,
      profile_id,
      revision: aspect!.revision,
    });
    return coreId;
  });
}

// POST /portal-api/submit  (requires can_submit). Creates a note scoped to
// the share's project (parent_entity_id).
const submitSchema = z.object({
  title: z.string().min(1).max(200),
  body: z.string().max(50_000).default(''),
});

portalRouter.post(
  '/submit',
  asyncHandler(async (req: Request, res: Response) => {
    const share = req.portal!.share;
    if (!share.can_submit) {
      res.status(403).json({ error: 'Submit not permitted by share link.' });
      return;
    }
    const parsed = submitSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid payload.', details: parsed.error.format() });
      return;
    }

    const id = await addPortalEntry(
      share,
      parsed.data.title,
      'note',
      'note',
      { content_md: parsed.data.body, source: 'portal-submit' },
      async (tx) => {
        const [counted] = await tx
          .update(shareLinks)
          .set({ submission_count: sql`${shareLinks.submission_count} + 1` })
          .where(
            and(
              eq(shareLinks.id, share.id),
              lt(shareLinks.submission_count, PORTAL_LIMITS.submissions),
            ),
          )
          .returning({ id: shareLinks.id });
        return !!counted;
      },
    );

    if (!id) {
      res.status(429).json({ error: 'The submission limit of this link is reached.' });
      return;
    }
    res.status(201).json({ id });
  }),
);
