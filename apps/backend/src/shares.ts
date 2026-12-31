/** Share link management, used by the REST and the tRPC routes. */
import { TRPCError } from '@trpc/server';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import type { TRPCContext } from '@syncrohws/shared-types';
import { db } from './db/client';
import { baseEntities, shareLinks, workspaceMembers } from './db/schema';
import { canManageShares } from './access';
import { hashToken, signShareToken } from './auth';
import { record } from './audit';
import { ShareScopeSchema } from './portal-filter';

export const createShareSchema = z.object({
  parent_entity_id: z.string().uuid().nullable().optional(),
  profile_id: z.string().min(1),
  workspace_id: z.string().min(1),
  label: z.string().max(120).optional(),
  scope: ShareScopeSchema.optional(),
  can_upload: z.boolean().optional(),
  can_submit: z.boolean().optional(),
  expires_in_seconds: z.number().int().positive().optional(),
});

type Ctx = Pick<TRPCContext, 'auth' | 'ipAddr'>;

const forbidden = () =>
  new TRPCError({ code: 'FORBIDDEN', message: 'You may not manage this share link.' });

export async function createShare(ctx: Ctx, input: z.infer<typeof createShareSchema>) {
  const { auth } = ctx;
  if (!(await canManageShares(auth, input.workspace_id, input.profile_id))) throw forbidden();

  if (input.parent_entity_id) {
    const [parent] = await db
      .select({ workspace_id: baseEntities.workspace_id, profile_id: baseEntities.profile_id })
      .from(baseEntities)
      .where(eq(baseEntities.id, input.parent_entity_id))
      .limit(1);
    if (
      !parent ||
      parent.workspace_id !== input.workspace_id ||
      (auth.kind === 'device' && parent.profile_id !== auth.profileId)
    ) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'Unknown parent entry.' });
    }
  }

  const [row] = await db
    .insert(shareLinks)
    .values({
      parent_entity_id: input.parent_entity_id ?? null,
      profile_id: input.profile_id,
      workspace_id: input.workspace_id,
      label: input.label ?? '',
      token_hash: 'pending',
      scope: input.scope ?? {},
      can_upload: input.can_upload ? 1 : 0,
      can_submit: input.can_submit ? 1 : 0,
      expires_at: input.expires_in_seconds
        ? new Date(Date.now() + input.expires_in_seconds * 1000)
        : null,
      created_by_user_id: auth.kind === 'user' || auth.kind === 'device' ? auth.userId : null,
      created_by_device_id: auth.kind === 'device' ? auth.deviceId : null,
    })
    .returning();
  if (!row) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR' });
  const token = signShareToken(row.id, input.expires_in_seconds);
  await db.update(shareLinks).set({ token_hash: hashToken(token) }).where(eq(shareLinks.id, row.id));

  void record(ctx, {
    action: 'share_link.create',
    target_kind: 'share_link',
    target_id: row.id,
    workspace_id: row.workspace_id,
    payload: {
      parent_entity_id: row.parent_entity_id,
      label: row.label,
      can_upload: !!row.can_upload,
      can_submit: !!row.can_submit,
      expires_in_seconds: input.expires_in_seconds ?? null,
    },
  });
  return { token, row };
}

/** Active links the caller may manage. */
export async function listShares({ auth }: Ctx) {
  let mine;
  if (auth.kind === 'device') {
    mine = eq(shareLinks.profile_id, auth.profileId);
  } else if (auth.kind === 'user') {
    const owned = await db
      .select({ id: workspaceMembers.workspace_id })
      .from(workspaceMembers)
      .where(and(eq(workspaceMembers.user_id, auth.userId), eq(workspaceMembers.role, 'owner')));
    if (owned.length === 0) return [];
    mine = inArray(shareLinks.workspace_id, owned.map((w) => w.id));
  } else {
    return [];
  }
  return db
    .select({
      id: shareLinks.id,
      parent_entity_id: shareLinks.parent_entity_id,
      profile_id: shareLinks.profile_id,
      workspace_id: shareLinks.workspace_id,
      label: shareLinks.label,
      scope: shareLinks.scope,
      can_upload: shareLinks.can_upload,
      can_submit: shareLinks.can_submit,
      expires_at: shareLinks.expires_at,
      revoked_at: shareLinks.revoked_at,
      created_at: shareLinks.created_at,
    })
    .from(shareLinks)
    .where(and(isNull(shareLinks.revoked_at), mine))
    .orderBy(desc(shareLinks.created_at));
}

/** An unknown id gets the same answer as someone else's link. */
export async function revokeShare(ctx: Ctx, id: string): Promise<void> {
  const [row] = await db.select().from(shareLinks).where(eq(shareLinks.id, id)).limit(1);
  if (!row || !(await canManageShares(ctx.auth, row.workspace_id, row.profile_id))) {
    throw forbidden();
  }
  await db
    .update(shareLinks)
    .set({ revoked_at: new Date() })
    .where(and(eq(shareLinks.id, id), isNull(shareLinks.revoked_at)));
  void record(ctx, {
    action: 'share_link.revoke',
    target_kind: 'share_link',
    target_id: id,
    workspace_id: row.workspace_id,
  });
}
