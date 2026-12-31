import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema';
import { env } from '../config/env';

export const pool = new Pool({
  connectionString: env.DATABASE_URL,
  max: 20,
  connectionTimeoutMillis: 5_000,
});

// Without a listener, losing an idle connection would end the process.
pool.on('error', (err) => console.error('[db] idle connection failed:', err.message));

export const db = drizzle(pool, { schema });
export type DB = typeof db;
