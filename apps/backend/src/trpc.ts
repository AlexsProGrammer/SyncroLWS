import { initTRPC, TRPCError } from '@trpc/server';
import type { TRPCContext, AuthContext } from '@syncrohws/shared-types';
import { isUnavailable } from './http';

const t = initTRPC.context<TRPCContext>().create({
  errorFormatter({ shape, error }) {
    // Never send stack traces, SQL or other internals.
    const { stack: _stack, ...data } = shape.data;
    const internal = error.code === 'INTERNAL_SERVER_ERROR';
    return { ...shape, data, message: internal ? 'Internal server error.' : shape.message };
  },
});

/** Turns "database not reachable" into 503 instead of 500. */
const availability = t.middleware(async ({ next }) => {
  const result = await next();
  if (!result.ok && isUnavailable(result.error)) {
    throw new TRPCError({
      code: 'SERVICE_UNAVAILABLE',
      message: 'Service temporarily unavailable.',
      cause: result.error,
    });
  }
  if (!result.ok && result.error.code === 'INTERNAL_SERVER_ERROR') {
    console.error('[trpc] request failed:', result.error.cause ?? result.error);
  }
  return result;
});

const procedure = t.procedure.use(availability);

export const router = t.router;
export const publicProcedure = procedure;

/**
 * Phase P — Procedure that allows ONLY a `pw_change_only`-scoped user token
 * OR a full-scope user token. Used by `auth.changePassword` so the forced
 * first-login pw-change flow can succeed.
 */
export const pwChangeProcedure = procedure.use(({ ctx, next }) => {
  if (ctx.auth.kind !== 'user') {
    throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Authentication required.' });
  }
  return next({ ctx: { ...ctx, auth: ctx.auth } });
});

/**
 * Authenticated procedure — full-scope user token OR device token. Used for
 * sync / general routes. `pw_change_only` tokens are explicitly rejected
 * here so a half-authenticated user cannot read or write anything beyond
 * their own password change.
 */
export const protectedProcedure = procedure.use(({ ctx, next }) => {
  const a = ctx.auth;
  if (a.kind === 'user') {
    if (a.scope !== 'full') {
      throw new TRPCError({
        code: 'FORBIDDEN',
        message: 'Password change required before continuing.',
      });
    }
    return next({ ctx: { ...ctx, auth: a as AuthContext } });
  }
  if (a.kind === 'device') {
    return next({ ctx: { ...ctx, auth: a as AuthContext } });
  }
  throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Authentication required.' });
});

/**
 * Phase P — admin-only procedure. Used for user management, audit log, and
 * device-pair / share-link admin (legacy `ownerProcedure` callers).
 */
export const adminProcedure = procedure.use(({ ctx, next }) => {
  const a = ctx.auth;
  if (a.kind !== 'user' || a.scope !== 'full' || a.orgRole !== 'admin') {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Admin credentials required.' });
  }
  return next({ ctx: { ...ctx, auth: a } });
});

/** @deprecated Phase P — kept as alias of {@link adminProcedure} for any
 *  external code still importing the old name. */
export const ownerProcedure = adminProcedure;

export { t };
