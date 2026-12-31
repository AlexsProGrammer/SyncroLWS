/**
 * Creates and drops throwaway Postgres databases for tests.
 *
 * `TEST_DATABASE_URL` points at a Postgres server whose user may create
 * databases. The database named in the URL is only used to issue
 * CREATE/DROP DATABASE; no test ever reads or writes its tables.
 */
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Client } from 'pg';

const MIGRATIONS_DIR = path.join(__dirname, '..', 'drizzle');

async function run(connectionString: string, statements: string[]): Promise<void> {
  const client = new Client({ connectionString });
  await client.connect();
  try {
    for (const statement of statements) await client.query(statement);
  } finally {
    await client.end();
  }
}

export async function createTestDatabase(): Promise<{ url: string; drop: () => Promise<void> }> {
  const serverUrl = process.env['TEST_DATABASE_URL'];
  if (!serverUrl) {
    throw new Error(
      'TEST_DATABASE_URL is not set. Start a throwaway Postgres, for example:\n' +
        '  docker run -d --rm -e POSTGRES_PASSWORD=test -p 127.0.0.1:55433:5432 postgres:16-alpine\n' +
        '  export TEST_DATABASE_URL=postgresql://postgres:test@127.0.0.1:55433/postgres',
    );
  }

  const name = `syncrolws_test_${randomUUID().replaceAll('-', '')}`;
  const url = new URL(serverUrl);
  url.pathname = `/${name}`;

  await run(serverUrl, [`CREATE DATABASE ${name}`]);
  const migrations = readdirSync(MIGRATIONS_DIR)
    .filter((file) => file.endsWith('.sql'))
    .sort()
    .map((file) => readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'));
  await run(url.toString(), migrations);

  return {
    url: url.toString(),
    drop: () => run(serverUrl, [`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`]),
  };
}

/** Settings the backend validates on import. Nothing here is a real secret. */
export function testEnv(databaseUrl: string): Record<string, string> {
  return {
    DATABASE_URL: databaseUrl,
    // Never contacted by these tests; only has to parse.
    MINIO_URL: 'http://127.0.0.1:9',
    JWT_SECRET: 'test-only-secret-test-only-secret-0000',
  };
}
