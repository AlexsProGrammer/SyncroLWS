// ── Env validation — MUST be the first import so the process crashes
// before any other module initialises with bad / missing config. ───────────────
import { env } from './config/env';

import { app, appRouter } from './app';
import { bootstrapAdmin } from './bootstrap';
import { runMigrations } from './db/migrate';

runMigrations(env.DATABASE_URL)
  .then(bootstrapAdmin)
  .then(() => {
    app.listen(env.PORT, () => {
      console.log(`[backend] Listening on http://localhost:${env.PORT}`);
    });
  })
  .catch((err) => {
    console.error('[backend] Startup failed:', err);
    process.exit(1);
  });

export { app, appRouter };
export type { AppRouter } from './routes/trpc';
