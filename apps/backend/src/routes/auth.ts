/**
 * Phase P — Auth tRPC router (multi-user).
 *
 * Routes:
 *   auth.login                 — public; password → user JWT (or scoped
 *                                pw-change token if must_change_password=1).
 *   auth.ownerLogin            — DEPRECATED alias of `login`, retained so
 *                                pre-Phase-P desktop pair flows keep working.
 *                                Refuses non-admin users.
 *   auth.changePassword        — pwChange-scoped or full-scope; clears the
 *                                must_change_password flag and returns a new
 *                                full-scope token.
 *   auth.me                    — protected; returns current auth context.
 *
 *   auth.users.list            — admin-only.
 *   auth.users.create          — admin-only; default password +
 *                                must_change_password=true.
 *   auth.users.update          — admin-only; display_name / org_role.
 *   auth.users.disable         — admin-only; set/unset disabled_at.
 *   auth.users.resetPassword   — admin-only; set new default pw,
 *                                must_change_password=true.
 *
 *   auth.devices.{pair,list,rename,revoke} — admin-only.
 *   auth.shareLinks.{create,list,revoke}   — own profile / owned workspaces.
 */
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { randomUUID } from 'crypto';
import { and, desc, eq, isNull, ne, sql } from 'drizzle-orm';
import { db } from '../db/client';
import { devices, users } from '../db/schema';
import {
  hashPassword,
  hashToken,
  signDeviceToken,
  signPasswordChangeToken,
  signUserToken,
  verifyPassword,
  MIN_PASSWORD_LENGTH,
  type OrgRole,
} from '../auth';
import {
  t,
  adminProcedure,
  protectedProcedure,
  publicProcedure,
  pwChangeProcedure,
} from '../trpc';
import { workspacesRouter } from './workspaces';
import { auditRouter } from './audit';
import { record, recordAnonymous } from '../audit';
import { createShare, createShareSchema, listShares, revokeShare } from '../shares';
import { clearLoginAttempts, countLoginAttempt } from '../rate-limit';

// ── helpers ──────────────────────────────────────────────────────────────────

const ORG_ROLE = z.enum(['admin', 'member']);

function asOrgRole(s: string): OrgRole {
  return s === 'admin' ? 'admin' : 'member';
}

async function loadUser(userId: string) {
  const rows = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  return rows[0] ?? null;
}

// ── login ────────────────────────────────────────────────────────────────────

const credentials = z.object({ email: z.string().email(), password: z.string().min(1) });

/** Compared against for unknown accounts, so that they take as long as known ones. */
const DUMMY_HASH = hashPassword(randomUUID());

/** Rate limit, password check and audit entry, shared by both login routes. */
async function checkLogin(ipAddr: string | undefined, input: z.infer<typeof credentials>) {
  countLoginAttempt(ipAddr, input.email);
  const [row] = await db.select().from(users).where(eq(users.email, input.email)).limit(1);
  const usable = row && !row.disabled_at;
  const ok = await verifyPassword(input.password, usable ? row.password_hash : await DUMMY_HASH);
  const reason = !row ? 'unknown' : row.disabled_at ? 'disabled' : !ok ? 'bad_password' : null;
  void recordAnonymous(ipAddr, {
    action: 'auth.login',
    target_kind: 'user',
    target_id: row?.id,
    payload: {
      email: input.email,
      ok: reason === null,
      ...(reason ? { reason } : { must_change_password: !!row!.must_change_password }),
    },
  });
  if (!row || reason) {
    throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Invalid credentials.' });
  }
  clearLoginAttempts(input.email);
  return row;
}

const login = publicProcedure.input(credentials).mutation(async ({ ctx, input }) => {
  const row = await checkLogin(ctx.ipAddr, input);
  const orgRole = asOrgRole(row.org_role);
  const user = {
    id: row.id,
    email: row.email,
    display_name: row.display_name,
    org_role: orgRole,
  };
  if (row.must_change_password) {
    const token = signPasswordChangeToken(row.id, orgRole, row.token_version);
    return { token, must_change_password: true as const, user };
  }
  const token = signUserToken(row.id, orgRole, 'full', row.token_version);
  return { token, must_change_password: false as const, user };
});

/** @deprecated alias of `login` that rejects non-admins so the desktop pair
 *  flow (which expects an admin-capable token) keeps working. */
const ownerLogin = publicProcedure.input(credentials).mutation(async ({ ctx, input }) => {
  const row = await checkLogin(ctx.ipAddr, input);
  if (row.org_role !== 'admin') {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Admin account required.' });
  }
  if (row.must_change_password) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'Password change required. Use auth.login then auth.changePassword.',
    });
  }
  const token = signUserToken(row.id, 'admin', 'full', row.token_version);
  return { token, owner: { id: row.id, email: row.email } };
});

// ── changePassword (works with full OR pw_change_only scope) ─────────────────

const changePassword = pwChangeProcedure
  .input(
    z.object({
      currentPassword: z.string().min(1),
      newPassword: z.string().min(MIN_PASSWORD_LENGTH),
      /** Revoke the paired devices too. User sessions always end. */
      signOutOtherDevices: z.boolean().default(true),
      /** The device the request comes from, if it is paired. */
      keepDeviceId: z.string().uuid().optional(),
    }),
  )
  .mutation(async ({ ctx, input }) => {
    if (ctx.auth.kind !== 'user') throw new TRPCError({ code: 'UNAUTHORIZED' });
    const userId = ctx.auth.userId;
    const row = await loadUser(userId);
    if (!row || row.disabled_at) throw new TRPCError({ code: 'UNAUTHORIZED' });
    const ok = await verifyPassword(input.currentPassword, row.password_hash);
    if (!ok) throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Current password incorrect.' });
    const hash = await hashPassword(input.newPassword);
    const [updated] = await db
      .update(users)
      .set({
        password_hash: hash,
        must_change_password: false,
        token_version: sql`${users.token_version} + 1`,
      })
      .where(eq(users.id, userId))
      .returning({ token_version: users.token_version });
    if (input.signOutOtherDevices) {
      await db
        .update(devices)
        .set({ revoked_at: new Date() })
        .where(
          and(
            eq(devices.user_id, userId),
            isNull(devices.revoked_at),
            input.keepDeviceId ? ne(devices.id, input.keepDeviceId) : undefined,
          ),
        );
    }
    void record(ctx, {
      action: 'auth.password_change',
      target_kind: 'user',
      target_id: userId,
    });
    const orgRole = asOrgRole(row.org_role);
    const token = signUserToken(userId, orgRole, 'full', updated!.token_version);
    return {
      token,
      user: {
        id: row.id,
        email: row.email,
        display_name: row.display_name,
        org_role: orgRole,
      },
    };
  });

// ── me ───────────────────────────────────────────────────────────────────────

const me = protectedProcedure.query(({ ctx }) => ({ auth: ctx.auth }));

// ── users (admin) ────────────────────────────────────────────────────────────

const usersRouter = t.router({
  list: adminProcedure.query(async () => {
    const rows = await db
      .select({
        id: users.id,
        email: users.email,
        display_name: users.display_name,
        org_role: users.org_role,
        must_change_password: users.must_change_password,
        disabled_at: users.disabled_at,
        created_at: users.created_at,
        created_by: users.created_by,
      })
      .from(users)
      .orderBy(desc(users.created_at));
    return rows;
  }),

  create: adminProcedure
    .input(
      z.object({
        email: z.string().email(),
        display_name: z.string().min(1).max(120),
        org_role: ORG_ROLE.default('member'),
        default_password: z.string().min(MIN_PASSWORD_LENGTH),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (ctx.auth.kind !== 'user') throw new TRPCError({ code: 'FORBIDDEN' });
      const existing = await db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, input.email))
        .limit(1);
      if (existing[0]) {
        throw new TRPCError({ code: 'CONFLICT', message: 'Email already in use.' });
      }
      const hash = await hashPassword(input.default_password);
      const inserted = await db
        .insert(users)
        .values({
          email: input.email,
          password_hash: hash,
          display_name: input.display_name,
          org_role: input.org_role,
          must_change_password: true,
          created_by: ctx.auth.userId,
        })
        .returning();
      const row = inserted[0];
      if (!row) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR' });
      void record(ctx, {
        action: 'user.create',
        target_kind: 'user',
        target_id: row.id,
        payload: { email: row.email, org_role: row.org_role },
      });
      return {
        id: row.id,
        email: row.email,
        display_name: row.display_name,
        org_role: asOrgRole(row.org_role),
      };
    }),

  update: adminProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        display_name: z.string().min(1).max(120).optional(),
        org_role: ORG_ROLE.optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (ctx.auth.kind !== 'user') throw new TRPCError({ code: 'FORBIDDEN' });
      const patch: Partial<{ display_name: string; org_role: string }> = {};
      if (input.display_name !== undefined) patch.display_name = input.display_name;
      if (input.org_role !== undefined) {
        // Prevent demoting the last admin.
        if (input.org_role !== 'admin') {
          const admins = await db
            .select({ id: users.id })
            .from(users)
            .where(and(eq(users.org_role, 'admin'), isNull(users.disabled_at)));
          if (admins.length <= 1 && admins[0]?.id === input.id) {
            throw new TRPCError({
              code: 'BAD_REQUEST',
              message: 'Cannot demote the last admin.',
            });
          }
        }
        patch.org_role = input.org_role;
      }
      if (Object.keys(patch).length === 0) return { success: true };
      await db.update(users).set(patch).where(eq(users.id, input.id));
      void record(ctx, {
        action: input.org_role !== undefined ? 'user.role_change' : 'user.update',
        target_kind: 'user',
        target_id: input.id,
        payload: patch,
      });
      return { success: true };
    }),

  disable: adminProcedure
    .input(z.object({ id: z.string().uuid(), disabled: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      if (ctx.auth.kind !== 'user') throw new TRPCError({ code: 'FORBIDDEN' });
      if (input.id === ctx.auth.userId && input.disabled) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Cannot disable yourself.' });
      }
      if (input.disabled) {
        // Don't allow disabling the last active admin.
        const target = await loadUser(input.id);
        if (target?.org_role === 'admin') {
          const admins = await db
            .select({ id: users.id })
            .from(users)
            .where(and(eq(users.org_role, 'admin'), isNull(users.disabled_at)));
          if (admins.length <= 1) {
            throw new TRPCError({
              code: 'BAD_REQUEST',
              message: 'Cannot disable the last active admin.',
            });
          }
        }
      }
      await db
        .update(users)
        .set({
          disabled_at: input.disabled ? new Date() : null,
          ...(input.disabled ? { token_version: sql`${users.token_version} + 1` } : {}),
        })
        .where(eq(users.id, input.id));
      void record(ctx, {
        action: 'user.disable',
        target_kind: 'user',
        target_id: input.id,
        payload: { disabled: input.disabled },
      });
      return { success: true };
    }),

  resetPassword: adminProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        new_default_password: z.string().min(MIN_PASSWORD_LENGTH),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const hash = await hashPassword(input.new_default_password);
      await db
        .update(users)
        .set({
          password_hash: hash,
          must_change_password: true,
          token_version: sql`${users.token_version} + 1`,
        })
        .where(eq(users.id, input.id));
      void record(ctx, {
        action: 'user.password_reset',
        target_kind: 'user',
        target_id: input.id,
      });
      return { success: true };
    }),
});

// ── devices ──────────────────────────────────────────────────────────────────

const devicesRouter = t.router({
  pair: adminProcedure
    .input(
      z.object({
        deviceName: z.string().min(1).max(120),
        profileId: z.string().min(1).max(120),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (ctx.auth.kind !== 'user') throw new TRPCError({ code: 'FORBIDDEN' });
      const userId = ctx.auth.userId;
      const inserted = await db
        .insert(devices)
        .values({
          user_id: userId,
          name: input.deviceName,
          profile_id: input.profileId,
          token_hash: 'pending',
        })
        .returning();
      const row = inserted[0];
      if (!row) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR' });
      const token = signDeviceToken(row.id, userId, input.profileId);
      const tokenHash = hashToken(token);
      await db.update(devices).set({ token_hash: tokenHash }).where(eq(devices.id, row.id));
      void record(ctx, {
        action: 'device.pair',
        target_kind: 'device',
        target_id: row.id,
        payload: { name: row.name, profile_id: row.profile_id },
      });
      return { token, device: { id: row.id, name: row.name, profile_id: row.profile_id } };
    }),

  list: adminProcedure.query(async ({ ctx }) => {
    if (ctx.auth.kind !== 'user') throw new TRPCError({ code: 'FORBIDDEN' });
    const userId = ctx.auth.userId;
    const rows = await db
      .select({
        id: devices.id,
        name: devices.name,
        profile_id: devices.profile_id,
        last_seen_at: devices.last_seen_at,
        created_at: devices.created_at,
        revoked_at: devices.revoked_at,
      })
      .from(devices)
      .where(eq(devices.user_id, userId))
      .orderBy(desc(devices.created_at));
    return rows;
  }),

  /**
   * Replace the calling device's token. The old one stays valid until the new
   * one is used, so a lost response does not lock the device out.
   */
  renew: protectedProcedure.mutation(async ({ ctx }) => {
    if (ctx.auth.kind !== 'device') throw new TRPCError({ code: 'FORBIDDEN' });
    const { deviceId, userId, profileId } = ctx.auth;
    const token = signDeviceToken(deviceId, userId, profileId);
    await db
      .update(devices)
      .set({ token_hash: hashToken(token), previous_token_hash: ctx.tokenHash ?? null })
      .where(eq(devices.id, deviceId));
    return { token };
  }),

  rename: adminProcedure
    .input(z.object({ id: z.string().uuid(), name: z.string().min(1).max(120) }))
    .mutation(async ({ ctx, input }) => {
      if (ctx.auth.kind !== 'user') throw new TRPCError({ code: 'FORBIDDEN' });
      const userId = ctx.auth.userId;
      await db
        .update(devices)
        .set({ name: input.name })
        .where(and(eq(devices.id, input.id), eq(devices.user_id, userId)));
      return { success: true };
    }),

  revoke: adminProcedure
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      if (ctx.auth.kind !== 'user') throw new TRPCError({ code: 'FORBIDDEN' });
      const userId = ctx.auth.userId;
      await db
        .update(devices)
        .set({ revoked_at: new Date() })
        .where(and(eq(devices.id, input.id), eq(devices.user_id, userId)));
      void record(ctx, {
        action: 'device.revoke',
        target_kind: 'device',
        target_id: input.id,
      });
      return { success: true };
    }),
});

// ── share links ──────────────────────────────────────────────────────────────
// Same rules as the REST routes: devices for their own profile, users for
// workspaces they own. See `shares.ts`.

const shareLinksRouter = t.router({
  create: protectedProcedure.input(createShareSchema).mutation(async ({ ctx, input }) => {
    const { token, row } = await createShare(ctx, input);
    return { token, share: { id: row.id, expires_at: row.expires_at } };
  }),

  list: protectedProcedure.query(({ ctx }) => listShares(ctx)),

  revoke: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      await revokeShare(ctx, input.id);
      return { success: true };
    }),
});

export const authRouter = t.router({
  login,
  ownerLogin,
  changePassword,
  me,
  users: usersRouter,
  devices: devicesRouter,
  shareLinks: shareLinksRouter,
  workspaces: workspacesRouter,
  audit: auditRouter,
});

export type AuthRouter = typeof authRouter;
