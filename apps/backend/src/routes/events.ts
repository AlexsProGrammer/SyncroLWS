/**
 * `GET /events`: Server-Sent Events that tell a client which workspace changed.
 * No content is sent; the client pulls as usual.
 *
 * Changes arrive through Postgres `LISTEN/NOTIFY`, so that several server
 * processes also work.
 */
import type { Request, Response } from 'express';
import { Client } from 'pg';
import type { AuthContext, SyncNotification } from '@syncrohws/shared-types';
import { workspaceRole } from '../access';
import { env } from '../config/env';
import { asyncHandler } from '../http';
import { SYNC_CHANNEL, type WorkspaceChange } from '../sync-notify';

/** How often the token of an open stream is checked again. */
const RECHECK_MS = Number(process.env['EVENTS_RECHECK_MS']) || 60_000;
/** Proxies close streams that stay silent. */
const HEARTBEAT_MS = 25_000;
const RECONNECT_MS = 2_000;

interface Stream {
  auth: AuthContext;
  res: Response;
  close: () => void;
}

const streams = new Set<Stream>();
let listener: Promise<Client> | null = null;

async function mayHear(auth: AuthContext, change: WorkspaceChange): Promise<boolean> {
  if (auth.kind === 'device') return auth.profileId === change.profile_id;
  if (auth.kind !== 'user') return false;
  if (auth.orgRole === 'admin') return true;
  return (await workspaceRole(change.workspace_id, auth.userId)) !== null;
}

function deliver(payload: string): void {
  const change = JSON.parse(payload) as WorkspaceChange;
  const message: SyncNotification = {
    workspace_id: change.workspace_id,
    revision: change.revision,
  };
  for (const stream of streams) {
    void mayHear(stream.auth, change)
      .then((allowed) => {
        if (allowed && streams.has(stream)) {
          stream.res.write(`data: ${JSON.stringify(message)}\n\n`);
        }
      })
      .catch((err) => console.error('[events] could not deliver:', err.message));
  }
}

/** One database connection that listens for all streams of this process. */
function listen(): Promise<Client> {
  listener ??= (async () => {
    const client = new Client({ connectionString: env.DATABASE_URL });
    const lost = (): void => {
      listener = null;
      // Clients reconnect and pull, so nothing that was missed stays missing.
      for (const stream of streams) stream.close();
    };
    client.on('error', (err) => {
      console.error('[events] database connection lost:', err.message);
      lost();
    });
    client.on('notification', (n) => {
      if (n.payload) deliver(n.payload);
    });
    try {
      await client.connect();
      await client.query(`LISTEN ${SYNC_CHANNEL}`);
    } catch (err) {
      listener = null;
      throw err;
    }
    return client;
  })();
  return listener;
}

/** For shutdown. */
export async function closeEventStreams(): Promise<void> {
  for (const stream of streams) stream.close();
  const current = listener;
  listener = null;
  await current?.then((client) => client.end()).catch(() => { /* already gone */ });
}

export function eventsHandler(
  resolveAuth: (header: string | undefined) => Promise<AuthContext>,
) {
  return asyncHandler(async (req: Request, res: Response) => {
    try {
      await listen();
    } catch {
      res.set('Retry-After', String(RECONNECT_MS / 1000));
      res.status(503).json({ error: 'Service temporarily unavailable.' });
      return;
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      // nginx would otherwise hold the messages back.
      'X-Accel-Buffering': 'no',
    });
    res.write(': connected\n\n');

    const header = req.header('authorization');
    const stream: Stream = {
      auth: req.auth!,
      res,
      close: () => {
        clearInterval(heartbeat);
        clearInterval(recheck);
        streams.delete(stream);
        res.end();
      },
    };
    const heartbeat = setInterval(() => res.write(': ping\n\n'), HEARTBEAT_MS);
    // A revoked token, a disabled user or a changed role must take effect.
    const recheck = setInterval(() => {
      void resolveAuth(header)
        .then((auth) => {
          if (auth.kind === 'anonymous') stream.close();
          else stream.auth = auth;
        })
        .catch(() => stream.close());
    }, RECHECK_MS);
    streams.add(stream);
    req.on('close', stream.close);
  });
}
