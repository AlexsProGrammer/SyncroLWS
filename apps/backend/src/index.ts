// ── Env validation — MUST be the first import so the process crashes
// before any other module initialises with bad / missing config. ───────────────
import { env } from './config/env';

import { app, appRouter } from './app';
import { bootstrapAdmin } from './bootstrap';
import { runMigrations } from './db/migrate';
import { pool } from './db/client';
import { ensureBucket } from './storage';
import { startMaintenance } from './maintenance';
import { closeEventStreams } from './routes/events';
import type { Server } from 'node:http';

function shutDownOn(signal: NodeJS.Signals, server: Server, stopJobs: () => void): void {
  process.once(signal, () => {
    console.log(`[backend] ${signal}: finishing running requests`);
    stopJobs();
    // Docker kills after 10 s; give up a little earlier.
    setTimeout(() => process.exit(1), 9_000).unref();
    // Open streams would keep the server from closing.
    void closeEventStreams();
    server.close(() => {
      void pool.end().finally(() => process.exit(0));
    });
    server.closeIdleConnections();
  });
}

runMigrations(env.DATABASE_URL)
  .then(bootstrapAdmin)
  .then(() => {
    ensureBucket().catch((err) => console.error('[storage] not reachable:', err.message));
    const server = app.listen(env.PORT, () => {
      console.log(`[backend] Listening on http://localhost:${env.PORT}`);
    });
    const stopJobs = startMaintenance();
    shutDownOn('SIGTERM', server, stopJobs);
    shutDownOn('SIGINT', server, stopJobs);
  })
  .catch((err) => {
    console.error('[backend] Startup failed:', err);
    process.exit(1);
  });

export { app, appRouter };
export type { AppRouter } from './routes/trpc';
