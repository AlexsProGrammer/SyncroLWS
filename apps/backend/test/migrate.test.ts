import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from 'pg';
import { afterEach, beforeEach, describe, expect, inject, it } from 'vitest';
import { MIGRATIONS_DIR, runMigrations } from '../src/db/migrate';
import { createTestDatabase } from './database';

const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();

describe('runMigrations', () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let client: Client;
  let dir: string;

  beforeEach(async () => {
    process.env['TEST_DATABASE_URL'] ??= inject('databaseUrl');
    database = await createTestDatabase({ migrate: false });
    client = new Client({ connectionString: database.url });
    await client.connect();
    dir = mkdtempSync(path.join(tmpdir(), 'migrations-'));
    cpSync(MIGRATIONS_DIR, dir, { recursive: true });
  });

  afterEach(async () => {
    await client.end();
    await database.drop();
    rmSync(dir, { recursive: true, force: true });
  });

  const applied = async () =>
    (await client.query('SELECT filename FROM schema_migrations ORDER BY filename')).rows.map(
      (r) => r.filename as string,
    );

  const insertEntity = () =>
    client.query(`
      INSERT INTO base_entities (id, profile_id, workspace_id, created_at, updated_at, revision)
      VALUES (gen_random_uuid(), 'p', 'w', now(), now(), 1)`);

  const entityCount = async () =>
    Number((await client.query('SELECT count(*) FROM base_entities')).rows[0].count);

  it('sets up an empty database', async () => {
    await runMigrations(database.url);
    expect(await applied()).toEqual(files);
    await insertEntity();
  });

  it('keeps the data on a second start', async () => {
    await runMigrations(database.url);
    await insertEntity();
    await runMigrations(database.url);
    await runMigrations(database.url);
    expect(await entityCount()).toBe(1);
  });

  it('takes over an existing database without running its files again', async () => {
    // What the old shell script left behind: all tables, no bookkeeping.
    for (const file of files) await client.query(readFileSync(path.join(dir, file), 'utf8'));
    await insertEntity();

    await runMigrations(database.url);

    expect(await applied()).toEqual(files);
    expect(await entityCount()).toBe(1);
  });

  it('runs only the missing files on an older database', async () => {
    for (const file of files.slice(0, 4)) {
      await client.query(readFileSync(path.join(dir, file), 'utf8'));
    }
    await insertEntity();

    await runMigrations(database.url);

    expect(await applied()).toEqual(files);
    expect(await entityCount()).toBe(1);
  });

  it('rolls back a broken file and stops', async () => {
    writeFileSync(path.join(dir, '9999_broken.sql'), 'CREATE TABLE half (id int); SELECT nope;');

    await expect(runMigrations(database.url, dir)).rejects.toThrow(/nope/);

    expect(await applied()).toEqual(files);
    const { rows } = await client.query(`SELECT to_regclass('half') AS half`);
    expect(rows[0].half).toBeNull();
  });

  it('refuses a file that was changed after it was applied', async () => {
    await runMigrations(database.url, dir);
    writeFileSync(path.join(dir, files[0]!), '-- edited');
    await expect(runMigrations(database.url, dir)).rejects.toThrow(/changed/);
  });

  it('copes with two starts at the same time', async () => {
    await Promise.all([runMigrations(database.url), runMigrations(database.url)]);
    expect(await applied()).toEqual(files);
  });
});
