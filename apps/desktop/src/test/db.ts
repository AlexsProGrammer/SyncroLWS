/**
 * In-memory stand-in for `@tauri-apps/plugin-sql`, backed by `node:sqlite`.
 * One database per path, like the connection pools of the real plugin.
 */
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

// On `globalThis`, because `vi.resetModules()` gives the plugin mock a fresh
// copy of this file and the `invoke` mock must see the same databases.
const shared = globalThis as { __testDatabases?: Map<string, DatabaseSync> };
const databases = (shared.__testDatabases ??= new Map<string, DatabaseSync>());

/** The plugin binds JS values; SQLite itself only knows a few types. */
function bind(params: readonly unknown[]): SQLInputValue[] {
  return params.map((value) => {
    if (value === undefined) return null;
    if (typeof value === 'boolean') return value ? 1 : 0;
    return value as SQLInputValue;
  });
}

/** `$1`, `$2`, … work in the plugin; turn them into SQLite's `?1`, `?2`, …. */
function normalise(sql: string): string {
  return sql.replace(/\$(\d+)/g, '?$1');
}

export default class Database {
  private constructor(private readonly db: DatabaseSync) {}

  static async load(path: string): Promise<Database> {
    let db = databases.get(path);
    if (!db) {
      db = new DatabaseSync(':memory:');
      databases.set(path, db);
    }
    return new Database(db);
  }

  async execute(sql: string, params: unknown[] = []) {
    const result = this.db.prepare(normalise(sql)).run(...bind(params));
    return { rowsAffected: Number(result.changes), lastInsertId: Number(result.lastInsertRowid) };
  }

  async select<T>(sql: string, params: unknown[] = []): Promise<T> {
    return this.db.prepare(normalise(sql)).all(...bind(params)) as T;
  }

  async close(): Promise<boolean> {
    return true;
  }
}

/** Stand-in for the Rust `execute_batch` command: all statements or none. */
export function runBatch(path: string, statements: { sql: string; params: unknown[] }[]): void {
  const db = databases.get(path);
  if (!db) throw new Error(`[test] no database at ${path}`);
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const s of statements) db.prepare(normalise(s.sql)).run(...bind(s.params));
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function resetDatabases(): void {
  for (const db of databases.values()) db.close();
  databases.clear();
}
