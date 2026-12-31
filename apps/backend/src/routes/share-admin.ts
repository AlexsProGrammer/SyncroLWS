/**
 * REST mirror of the `auth.shareLinks` tRPC router, used by the desktop UI.
 * Auth: full-scope user or device token; the rules live in `shares.ts`.
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../http';
import { createShare, createShareSchema, listShares, revokeShare } from '../shares';

export const shareAdminRouter = Router();

const context = (req: Request) => ({ auth: req.auth!, ipAddr: req.ip });

shareAdminRouter.post(
  '/',
  asyncHandler(async (req: Request, res: Response) => {
    const parsed = createShareSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid payload.', details: parsed.error.format() });
      return;
    }
    const { token, row } = await createShare(context(req), parsed.data);
    res.status(201).json({
      token,
      share: {
        id: row.id,
        expires_at: row.expires_at,
        label: row.label,
        profile_id: row.profile_id,
        workspace_id: row.workspace_id,
        parent_entity_id: row.parent_entity_id,
      },
    });
  }),
);

shareAdminRouter.get(
  '/',
  asyncHandler(async (req: Request, res: Response) => {
    res.json({ links: await listShares(context(req)) });
  }),
);

shareAdminRouter.delete(
  '/:id',
  asyncHandler(async (req: Request, res: Response) => {
    const id = z.string().uuid().safeParse(req.params['id']);
    if (!id.success) {
      res.status(400).json({ error: 'Invalid id.' });
      return;
    }
    await revokeShare(context(req), id.data);
    res.json({ success: true });
  }),
);
