// The Express app, without bootstrap or listen, so that tests can run it on
// their own port. `index.ts` starts it.

import { env } from './config/env';

import express, { type Request, type Response, type NextFunction } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { TRPCError } from '@trpc/server';
import { createExpressMiddleware } from '@trpc/server/adapters/express';
import { randomUUID } from 'crypto';
import path from 'path';
import { eq } from 'drizzle-orm';
import { appRouter } from './routes/trpc';
import { uploadRouter } from './routes/upload';
import { filesRouter } from './routes/files';
import { portalRouter } from './routes/portal';
import { shareAdminRouter } from './routes/share-admin';
import { eventsHandler } from './routes/events';
import { db, pool } from './db/client';
import { ensureBucket } from './storage';
import { asyncHandler, errorHandler, isUnavailable } from './http';
import { devices, shareLinks, users } from './db/schema';
import { hashToken, parseBearer, verifyToken } from './auth';
import type { AuthContext, TRPCContext } from '@syncrohws/shared-types';

const app = express();

app.set('trust proxy', env.TRUST_PROXY);

app.use(
  helmet({
    // HTTPS is the reverse proxy's job; upgrading would break local http.
    contentSecurityPolicy: { directives: { upgradeInsecureRequests: null } },
  }),
);

/** Origins of the desktop app (Linux/macOS and Windows). */
const APP_ORIGINS = ['tauri://localhost', 'http://tauri.localhost', 'https://tauri.localhost'];
const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

// Other origins get no CORS headers. The portal is served from this server and
// needs none.
app.use(
  cors({
    origin: (origin, callback) => {
      const allowed =
        !!origin &&
        (APP_ORIGINS.includes(origin) ||
          env.CORS_ORIGINS.includes(origin) ||
          (env.NODE_ENV !== 'production' && LOCAL_ORIGIN.test(origin)));
      callback(null, allowed);
    },
  }),
);
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

async function resolveAuth(authHeader: string | undefined): Promise<AuthContext> {
  const token = parseBearer(authHeader);
  if (!token) return { kind: 'anonymous' };
  const decoded = verifyToken(token);
  if (!decoded) return { kind: 'anonymous' };

  if (decoded.kind === 'user') {
    // Re-validate the user row each request (cheap; lets us enforce
    // disable / role-change without waiting for token expiry).
    const rows = await db.select().from(users).where(eq(users.id, decoded.sub)).limit(1);
    const row = rows[0];
    if (!row || row.disabled_at || decoded.tv !== row.token_version) return { kind: 'anonymous' };
    const orgRole = row.org_role === 'admin' ? 'admin' : 'member';
    const scope = decoded.scope === 'pw_change_only' ? 'pw_change_only' : 'full';
    // If the server still flags must_change_password but the token claims
    // full scope (e.g. issued before the flag was re-set), force pw_change.
    const effectiveScope = row.must_change_password ? 'pw_change_only' : scope;
    return {
      kind: 'user',
      userId: row.id,
      orgRole,
      scope: effectiveScope,
      email: row.email,
      displayName: row.display_name,
    };
  }

  if (decoded.kind === 'device') {
    const tokenHash = hashToken(token);
    const rows = await db
      .select({ device: devices, disabled_at: users.disabled_at })
      .from(devices)
      .innerJoin(users, eq(users.id, devices.user_id))
      .where(eq(devices.id, decoded.sub))
      .limit(1);
    const row = rows[0]?.device;
    if (!row || row.revoked_at || rows[0]!.disabled_at) return { kind: 'anonymous' };
    const current = row.token_hash === tokenHash;
    if (!current && row.previous_token_hash !== tokenHash) return { kind: 'anonymous' };
    db.update(devices)
      // The first use of a renewed token retires the one before it.
      .set({ last_seen_at: new Date(), ...(current ? { previous_token_hash: null } : {}) })
      .where(eq(devices.id, row.id))
      .catch(() => { /* ignore */ });
    return {
      kind: 'device',
      deviceId: row.id,
      userId: row.user_id,
      profileId: row.profile_id,
    };
  }

  if (decoded.kind === 'share') {
    const tokenHash = hashToken(token);
    const rows = await db
      .select()
      .from(shareLinks)
      .where(eq(shareLinks.id, decoded.sub))
      .limit(1);
    const row = rows[0];
    if (!row || row.revoked_at || row.token_hash !== tokenHash) {
      return { kind: 'anonymous' };
    }
    if (row.expires_at && row.expires_at.getTime() < Date.now()) {
      return { kind: 'anonymous' };
    }
    return { kind: 'share', shareId: row.id };
  }

  return { kind: 'anonymous' };
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

const attachAuth = asyncHandler(async (req, _res, next) => {
  req.auth = await resolveAuth(req.header('authorization'));
  next();
});

function requireOwnerOrDevice(req: Request, res: Response, next: NextFunction): void {
  const a = req.auth;
  if (!a) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (a.kind === 'user' && a.scope === 'full') return next();
  if (a.kind === 'device') return next();
  res.status(401).json({ error: 'Authentication required.' });
}

app.use(
  '/trpc',
  createExpressMiddleware({
    router: appRouter,
    createContext: async ({ req }): Promise<TRPCContext> => {
      const token = parseBearer(req.header('authorization'));
      let auth: AuthContext;
      try {
        auth = await resolveAuth(req.header('authorization'));
      } catch (err) {
        if (!isUnavailable(err)) throw err;
        throw new TRPCError({
          code: 'SERVICE_UNAVAILABLE',
          message: 'Service temporarily unavailable.',
        });
      }
      return {
        requestId: randomUUID(),
        auth,
        ipAddr: (req.ip ?? req.socket.remoteAddress ?? '').toString() || undefined,
        tokenHash: token ? hashToken(token) : undefined,
      };
    },
  }),
);

// Live updates for the desktop app. The handler re-checks the token itself.
app.get('/events', attachAuth, requireOwnerOrDevice, eventsHandler(resolveAuth));

app.use('/upload', attachAuth, requireOwnerOrDevice, uploadRouter);

app.use('/files', attachAuth, requireOwnerOrDevice, filesRouter);

// Phase M — owner-managed share-link admin (REST mirror of the
// `auth.shareLinks` tRPC router for the desktop UI's plain-fetch path).
app.use('/share-links', attachAuth, requireOwnerOrDevice, shareAdminRouter);

// Phase M — public client portal API (token-gated via share JWT, validated
// inside the router itself).
app.use('/portal-api', portalRouter);

const webDistPath = path.join(__dirname, 'web', 'dist');
app.use('/portal', express.static(webDistPath));
app.get('/portal/:projectId', (_req: Request, res: Response) => {
  res.sendFile(path.join(webDistPath, 'index.html'));
});

/** The process runs. */
app.get('/health', (_req: Request, res: Response) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/** The database and the file storage can be reached. */
app.get(
  '/ready',
  asyncHandler(async (_req: Request, res: Response) => {
    const [database, storage] = await Promise.all(
      [pool.query('SELECT 1'), ensureBucket()].map((check) =>
        within<unknown>(check, 3_000).then(
          () => true,
          () => false,
        ),
      ),
    );
    res.status(database && storage ? 200 : 503).json({ database, storage });
  }),
);

app.use(errorHandler);

export { app, appRouter };
