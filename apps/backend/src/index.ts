// ── Env validation — MUST be the first import so the process crashes
// before any other module initialises with bad / missing config. ───────────────
import { env } from './config/env';

import { app, appRouter } from './app';
import { bootstrapAdmin } from './bootstrap';

bootstrapAdmin()
  .then(() => {
    app.listen(env.PORT, () => {
      console.log(`[backend] Listening on http://localhost:${env.PORT}`);
    });
  })
  .catch((err) => {
    console.error('[backend] Bootstrap failed:', err);
    process.exit(1);
  });

export { app, appRouter };
export type { AppRouter } from './routes/trpc';
