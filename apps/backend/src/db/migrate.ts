/**
 * Migration runner: applies each SQL file in `drizzle/` exactly once.
 *
 * Applied files are recorded in `schema_migrations`. Every file runs in its own
 * transaction; on an error it is rolled back and the server must not start.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Client } from 'pg';

export const MIGRATIONS_DIR = path.join(__dirname, '..', '..', 'drizzle');

/** Arbitrary, but must stay the same across releases. */
const LOCK_KEY = 727_001;

/**
 * Servers set up before `schema_migrations` existed ran every file on every
 * start. For those, a file counts as applied when its result is present.
 */
const BASELINE: Record<string, { table: string; column?: string }> = {
  '0000_phase_h_auth.sql': { table: 'devices' },
  '0001_phase_i_sync.sql': { table: 'entity_aspects' },
  '0002_phase_m_share_scope.sql': { table: 'share_links', column: 'workspace_id' },
  '0003_phase_p_users.sql': { table: 'users' },
  '0004_phase_q_workspace_acl.sql': { table: 'workspaces' },
  '0005_phase_r_audit.sql': { table: 'audit_log' },
};

interface Migration {
  filename: string;
  sql: string;
  checksum: string;
}

function readMigrations(dir: string): Migration[] {
  return readdirSync(dir)
    .filter((file) => file.endsWith('.sql'))
    .sort()
    .map((filename) => {
      const sql = readFileSync(path.join(dir, filename), 'utf8');
      // Line endings must not change the checksum (Git on Windows).
      const checksum = createHash('sha256').update(sql.replace(/\r\n/g, '\n')).digest('hex');
      return { filename, sql, checksum };
    });
}

async function exists(client: Client, table: string, column?: string): Promise<boolean> {
  const { rowCount } = column
    ? await client.query(
        `SELECT 1 FROM information_schema.columns
          WHERE table_schema = current_schema() AND table_name = $1 AND column_name = $2`,
        [table, column],
      )
    : await client.query(
        `SELECT 1 FROM information_schema.tables
          WHERE table_schema = current_schema() AND table_name = $1`,
        [table],
      );
  return (rowCount ?? 0) > 0;
}

async function record(client: Client, migration: Migration): Promise<void> {
  await client.query('INSERT INTO schema_migrations (filename, checksum) VALUES ($1, $2)', [
    migration.filename,
    migration.checksum,
  ]);
}

async function transaction(client: Client, work: () => Promise<void>): Promise<void> {
  await client.query('BEGIN');
  try {
    await work();
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  }
}

/** Create the bookkeeping table and, on an existing server, fill it in. */
async function prepare(client: Client, migrations: Migration[]): Promise<void> {
  if (await exists(client, 'schema_migrations')) return;

  // One transaction: a crash must not leave an empty table behind, or the next
  // start would run every file against the existing database.
  await transaction(client, async () => {
    const { rowCount } = await client.query(
      `SELECT 1 FROM information_schema.tables WHERE table_schema = current_schema() LIMIT 1`,
    );
    const hasData = (rowCount ?? 0) > 0;

    await client.query(`
      CREATE TABLE schema_migrations (
        filename   text PRIMARY KEY,
        checksum   text NOT NULL,
        applied_at timestamp with time zone NOT NULL DEFAULT now()
      )`);
    if (!hasData) return;

    for (const migration of migrations) {
      const marker = BASELINE[migration.filename];
      if (marker && (await exists(client, marker.table, marker.column))) {
        await record(client, migration);
        console.log(`[migrate] already present, not run: ${migration.filename}`);
      }
    }
  });
}

export async function runMigrations(connectionString: string, dir = MIGRATIONS_DIR): Promise<void> {
  const migrations = readMigrations(dir);
  if (migrations.length === 0) throw new Error(`[migrate] no SQL files in ${dir}`);

  const client = new Client({ connectionString });
  await client.connect();
  try {
    // Held until the connection closes, so two starts cannot run side by side.
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
    await prepare(client, migrations);

    const { rows } = await client.query<{ filename: string; checksum: string }>(
      'SELECT filename, checksum FROM schema_migrations',
    );
    const applied = new Map(rows.map((r) => [r.filename, r.checksum]));

    // Check every applied file before changing anything.
    for (const { filename, checksum } of migrations) {
      const previous = applied.get(filename);
      if (previous !== undefined && previous !== checksum) {
        throw new Error(
          `[migrate] ${filename} was changed after it was applied. ` +
            'Restore the original file and put the change into a new one.',
        );
      }
    }

    for (const migration of migrations) {
      if (applied.has(migration.filename)) continue;
      try {
        await transaction(client, async () => {
          await client.query(migration.sql);
          await record(client, migration);
        });
      } catch (err) {
        console.error(`[migrate] failed and rolled back: ${migration.filename}`);
        throw err;
      }
      console.log(`[migrate] applied ${migration.filename}`);
    }
  } finally {
    await client.end();
  }
}
