import Database from '@tauri-apps/plugin-sql';
import { invoke } from '@tauri-apps/api/core';
import { Mutex } from 'async-mutex';

// ═══════════════════════════════════════════════════════════════════════════════
// Two-level database architecture:
//   Profile DB  → profiles/<uuid>/data.sqlite    (workspaces, active_tools)
//   Workspace DB → profiles/<uuid>/workspaces/<uuid>/data.sqlite (entities, files)
// ═══════════════════════════════════════════════════════════════════════════════

let _profileDb: Database | null = null;
let _currentProfileId: string | null = null;

let _workspaceDb: Database | null = null;
let _currentWorkspaceId: string | null = null;

// ── Pool settle helper ────────────────────────────────────────────────────────
// @tauri-apps/plugin-sql caches connection pools by path on the Rust/sqlx side.
// Calling .close() destroys the pool but leaves a dead handle in that cache, so
// the next Database.load(same path) acquires from the closed pool and throws
// "attempted to acquire a connection on a closed pool".
// Fix: never call .close() — just null the JS reference so the pool keeps
// running and is safely reused on next Database.load(). A short settle delay
// guards against any in-flight queries that may still be draining.
function dbSettle(): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, 80));
}

// ── Write serialisation (Step 3.1 / 3.2) ────────────────────────────────────
// A single module-level mutex ensures that only one SQLite write callback runs
// at a time, preventing "database is locked" errors caused by concurrent store
// mutations from different Zustand slices.
const writeMutex = new Mutex();

/**
 * Serialises concurrent SQLite write operations behind a single Mutex.
 * Wrap every db.execute() block that mutates local state in this helper so
 * that parallel store actions cannot race on the same SQLite file.
 */
export async function executeWriteAtomic(callback: () => Promise<void>): Promise<void> {
  await writeMutex.runExclusive(callback);
}

// ── Transactions ──────────────────────────────────────────────────────────────

export interface Statement {
  sql: string;
  params?: unknown[];
}

/**
 * Run statements on the active workspace DB in one transaction. The SQL plugin
 * uses a connection pool, so `BEGIN` / `COMMIT` sent through `execute` could
 * reach different connections; the Rust command holds a single one.
 */
export async function executeBatch(statements: Statement[]): Promise<void> {
  if (!_currentProfileId || !_currentWorkspaceId) {
    throw new Error('[db] No workspace database loaded.');
  }
  await runBatchOn(_currentProfileId, _currentWorkspaceId, statements);
}

async function runBatchOn(
  profileId: string,
  workspaceId: string,
  statements: Statement[],
): Promise<void> {
  if (statements.length === 0) return;
  await invoke('execute_batch', {
    profileId,
    workspaceId,
    statements: statements.map((s) => ({ sql: s.sql, params: s.params ?? [] })),
  });
}

/** A connection that stays on its workspace, whichever one is open in the UI. */
export interface WorkspaceHandle {
  workspaceId: string;
  db: Database;
  /** All statements or none. */
  batch: (statements: Statement[]) => Promise<void>;
}

/** Open a workspace database without switching to it. */
export async function openWorkspaceDB(workspaceId: string): Promise<WorkspaceHandle> {
  const profileId = _currentProfileId;
  if (!profileId) {
    throw new Error('[db] Cannot open a workspace DB — no profile loaded.');
  }
  const db =
    _workspaceDb && _currentWorkspaceId === workspaceId
      ? _workspaceDb
      : await loadAndMigrate(profileId, workspaceId);
  return {
    workspaceId,
    db,
    batch: (statements) => runBatchOn(profileId, workspaceId, statements),
  };
}

/** Running loads by path, so that two callers never migrate one file at once. */
const loading = new Map<string, Promise<Database>>();

async function loadAndMigrate(profileId: string, workspaceId: string): Promise<Database> {
  const workspacePath = await invoke<string>('create_workspace_folder', {
    profileUuid: profileId,
    workspaceUuid: workspaceId,
  });
  let load = loading.get(workspacePath);
  if (!load) {
    load = (async () => {
      const db = await Database.load(`sqlite:${workspacePath}/data.sqlite`);
      await runWorkspaceMigrations(db);
      return db;
    })().finally(() => loading.delete(workspacePath));
    loading.set(workspacePath, load);
  }
  return load;
}

// ── Profile DB ────────────────────────────────────────────────────────────────

/**
 * Returns the active profile-level SQLite database connection.
 * Throws if no profile has been loaded yet.
 */
export function getDB(): Database {
  if (!_profileDb) {
    throw new Error(
      '[db] No profile database loaded. Call loadProfileDB(profileId) before accessing the DB.',
    );
  }
  return _profileDb;
}

/**
 * Load (or switch to) the SQLite database for a specific profile.
 * This DB holds workspace metadata and profile-level settings.
 */
export async function loadProfileDB(profileId: string): Promise<Database> {
  if (_profileDb && _currentProfileId === profileId) return _profileDb;

  // Unload the workspace DB first (without closing the underlying pool)
  await closeWorkspaceDB();

  // Drop the JS reference to the old profile DB without calling .close().
  // Closing destroys the sqlx pool on the Rust side but leaves a dead handle
  // cached by path — subsequent Database.load(same path) then throws
  // "attempted to acquire a connection on a closed pool".
  if (_profileDb) {
    _profileDb = null;
    _currentProfileId = null;
    await dbSettle(); // allow any in-flight queries to drain
  }

  const profilePath = await invoke<string>('create_profile_folder', { uuid: profileId });

  _profileDb = await Database.load(`sqlite:${profilePath}/data.sqlite`);
  _currentProfileId = profileId;

  await runProfileMigrations(_profileDb);

  console.log(`[db] Profile DB loaded: ${profileId}`);
  return _profileDb;
}

/**
 * Close the current profile database (and workspace DB if open).
 */
export async function closeProfileDB(): Promise<void> {
  await closeWorkspaceDB();
  if (_profileDb) {
    // Drop reference only — do not call .close() to avoid poisoning the cached pool.
    _profileDb = null;
    _currentProfileId = null;
  }
}

export function getCurrentProfileId(): string | null {
  return _currentProfileId;
}

/**
 * Returns true when a profile DB is open and matches the given profile ID.
 * Used to guard against the early-return in setActiveProfile on cold starts
 * where activeProfileId is persisted but the DB reference is not.
 */
export function isProfileDBLoaded(profileId: string): boolean {
  return _profileDb !== null && _currentProfileId === profileId;
}

// ── Profile Settings Helpers ──────────────────────────────────────────────────

export async function getProfileSetting(key: string): Promise<string | null> {
  const db = getDB();
  const rows = await db.select<{ value: string }[]>(
    `SELECT value FROM profile_settings WHERE key = ?`,
    [key],
  );
  return rows[0]?.value ?? null;
}

export async function setProfileSetting(key: string, value: string): Promise<void> {
  const db = getDB();
  await db.execute(
    `INSERT OR REPLACE INTO profile_settings (key, value) VALUES (?, ?)`,
    [key, value],
  );
}

// ── Workspace DB ──────────────────────────────────────────────────────────────

/**
 * Returns the active workspace-level SQLite database connection.
 * Throws if no workspace has been loaded yet.
 */
export function getWorkspaceDB(): Database {
  if (!_workspaceDb) {
    throw new Error(
      '[db] No workspace database loaded. Call loadWorkspaceDB(workspaceId) before accessing.',
    );
  }
  return _workspaceDb;
}

/**
 * Load (or switch to) the SQLite database for a specific workspace.
 * Requires the profile DB to be loaded first.
 */
export async function loadWorkspaceDB(workspaceId: string): Promise<Database> {
  if (!_currentProfileId) {
    throw new Error('[db] Cannot load workspace DB — no profile loaded.');
  }

  if (_workspaceDb && _currentWorkspaceId === workspaceId) return _workspaceDb;

  // Drop the previous workspace DB reference (no .close() — see loadProfileDB comment)
  await closeWorkspaceDB();

  _workspaceDb = await loadAndMigrate(_currentProfileId, workspaceId);
  _currentWorkspaceId = workspaceId;

  console.log(`[db] Workspace DB loaded: ${workspaceId}`);
  return _workspaceDb;
}

/**
 * Close the current workspace database.
 */
export async function closeWorkspaceDB(): Promise<void> {
  if (_workspaceDb) {
    // Drop reference only — do not call .close() to avoid poisoning the cached pool.
    _workspaceDb = null;
    _currentWorkspaceId = null;
    await dbSettle(); // allow any in-flight queries to drain
  }
}

export function getCurrentWorkspaceId(): string | null {
  return _currentWorkspaceId;
}

// ── Profile Migrations ────────────────────────────────────────────────────────

const PROFILE_MIGRATION = `
CREATE TABLE IF NOT EXISTS \`workspaces\` (
  \`id\` text PRIMARY KEY NOT NULL,
  \`name\` text NOT NULL,
  \`description\` text DEFAULT '' NOT NULL,
  \`icon\` text DEFAULT 'folder' NOT NULL,
  \`color\` text DEFAULT '#6366f1' NOT NULL,
  \`parent_id\` text,
  \`sort_order\` integer DEFAULT 0 NOT NULL,
  \`created_at\` text NOT NULL,
  \`updated_at\` text NOT NULL,
  \`deleted_at\` text
);
CREATE TABLE IF NOT EXISTS \`active_tools\` (
  \`profile_id\` text NOT NULL,
  \`tool_id\` text NOT NULL,
  \`is_enabled\` integer DEFAULT 1 NOT NULL
);
CREATE TABLE IF NOT EXISTS \`profile_settings\` (
  \`key\` text PRIMARY KEY NOT NULL,
  \`value\` text NOT NULL
);
CREATE TABLE IF NOT EXISTS \`workspace_view\` (
  \`workspace_id\` text PRIMARY KEY NOT NULL,
  \`parent_id\` text,
  \`sort_order\` integer DEFAULT 0 NOT NULL,
  \`hidden\` integer DEFAULT 0 NOT NULL
);
CREATE TABLE IF NOT EXISTS \`workspace_membership_cache\` (
  \`workspace_id\` text PRIMARY KEY NOT NULL,
  \`owner_user_id\` text NOT NULL,
  \`owner_display_name\` text DEFAULT '' NOT NULL,
  \`role\` text NOT NULL,
  \`member_user_ids\` text DEFAULT '[]' NOT NULL,
  \`last_synced_at\` text NOT NULL
);
`;

async function runProfileMigrations(db: Database): Promise<void> {
  const statements = PROFILE_MIGRATION
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);

  for (const stmt of statements) {
    await db.execute(stmt);
  }

  await db.execute(`CREATE INDEX IF NOT EXISTS idx_workspaces_parent ON workspaces(parent_id);`);
  await db.execute(`CREATE INDEX IF NOT EXISTS idx_workspaces_deleted ON workspaces(deleted_at);`);

  // Plan 05: sync of the workspace list. A row is unsent when its content differs
  // from `base_json`, the version last seen on the server.
  await ensureColumn(db, 'workspaces', 'revision', `\`revision\` integer NOT NULL DEFAULT 0`);
  await ensureColumn(db, 'workspaces', 'base_json', `\`base_json\` text`);

  console.log('[db] Profile migrations complete');
}

// ── Workspace Migrations ──────────────────────────────────────────────────────

const WORKSPACE_MIGRATION = `
CREATE TABLE IF NOT EXISTS \`base_entities\` (
  \`id\` text PRIMARY KEY NOT NULL,
  \`title\` text DEFAULT '' NOT NULL,
  \`description\` text DEFAULT '' NOT NULL,
  \`description_json\` text,
  \`color\` text DEFAULT '#6366f1' NOT NULL,
  \`icon\` text DEFAULT 'box' NOT NULL,
  \`tags\` text DEFAULT '[]' NOT NULL,
  \`parent_id\` text,
  \`created_at\` text NOT NULL,
  \`updated_at\` text NOT NULL,
  \`deleted_at\` text
);
CREATE TABLE IF NOT EXISTS \`entity_aspects\` (
  \`id\` text PRIMARY KEY NOT NULL,
  \`entity_id\` text NOT NULL,
  \`aspect_type\` text NOT NULL,
  \`data\` text DEFAULT '{}' NOT NULL,
  \`tool_instance_id\` text,
  \`sort_order\` integer DEFAULT 0 NOT NULL,
  \`created_at\` text NOT NULL,
  \`updated_at\` text NOT NULL,
  \`deleted_at\` text
);
CREATE TABLE IF NOT EXISTS \`entity_relations\` (
  \`id\` text PRIMARY KEY NOT NULL,
  \`from_entity_id\` text NOT NULL,
  \`to_entity_id\` text NOT NULL,
  \`kind\` text NOT NULL,
  \`metadata\` text DEFAULT '{}' NOT NULL,
  \`created_at\` text NOT NULL
);
CREATE TABLE IF NOT EXISTS \`workspace_tools\` (
  \`id\` text PRIMARY KEY NOT NULL,
  \`tool_id\` text NOT NULL,
  \`name\` text NOT NULL,
  \`description\` text DEFAULT '' NOT NULL,
  \`config\` text DEFAULT '{}' NOT NULL,
  \`sort_order\` integer DEFAULT 0 NOT NULL,
  \`created_at\` text NOT NULL
);
CREATE TABLE IF NOT EXISTS \`local_files\` (
  \`hash\` text PRIMARY KEY NOT NULL,
  \`local_path\` text NOT NULL,
  \`mime_type\` text DEFAULT 'application/octet-stream' NOT NULL,
  \`size_bytes\` integer NOT NULL,
  \`reference_count\` integer DEFAULT 1 NOT NULL,
  \`created_at\` text NOT NULL
);
CREATE TABLE IF NOT EXISTS \`analytics_datasets\` (
  \`id\` text PRIMARY KEY NOT NULL,
  \`name\` text NOT NULL,
  \`row_count\` integer DEFAULT 0 NOT NULL,
  \`headers\` text DEFAULT '[]' NOT NULL,
  \`created_at\` text NOT NULL
);
CREATE TABLE IF NOT EXISTS \`analytics_raw_records\` (
  \`id\` integer PRIMARY KEY AUTOINCREMENT,
  \`dataset_id\` text NOT NULL,
  \`row_index\` integer NOT NULL,
  \`cells\` text NOT NULL
);
`;

/**
 * Idempotent ALTER TABLE — adds the column only if it isn't already present.
 * Used to upgrade existing dev DBs to the Phase A hybrid schema without
 * requiring a full reset.
 */
async function ensureColumn(
  db: Database,
  table: string,
  column: string,
  ddl: string,
): Promise<void> {
  const rows = await db.select<{ name: string }[]>(
    `SELECT name FROM pragma_table_info(?) WHERE name = ?`,
    [table, column],
  );
  if (rows.length === 0) {
    await db.execute(`ALTER TABLE \`${table}\` ADD COLUMN ${ddl};`);
  }
}

/**
 * Idempotent ALTER TABLE — drops the column if it is still present.
 * Used in Phase F to remove the legacy type/payload/metadata columns.
 */
async function dropColumnIfExists(
  db: Database,
  table: string,
  column: string,
): Promise<void> {
  const rows = await db.select<{ name: string }[]>(
    `SELECT name FROM pragma_table_info(?) WHERE name = ?`,
    [table, column],
  );
  if (rows.length > 0) {
    await db.execute(`ALTER TABLE \`${table}\` DROP COLUMN \`${column}\`;`);
  }
}

async function runWorkspaceMigrations(db: Database): Promise<void> {
  const statements = WORKSPACE_MIGRATION
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);

  for (const stmt of statements) {
    await db.execute(stmt);
  }

  // Phase A: backfill new core columns on pre-existing dev DBs.
  await ensureColumn(db, 'base_entities', 'title', `\`title\` text DEFAULT '' NOT NULL`);
  await ensureColumn(db, 'base_entities', 'description', `\`description\` text DEFAULT '' NOT NULL`);
  await ensureColumn(db, 'base_entities', 'description_json', `\`description_json\` text`);
  await ensureColumn(db, 'base_entities', 'color', `\`color\` text DEFAULT '#6366f1' NOT NULL`);
  await ensureColumn(db, 'base_entities', 'icon', `\`icon\` text DEFAULT 'box' NOT NULL`);

  // Phase F: drop legacy columns if any older dev DB still has them.
  // FTS5 tables with content='base_entities' must be torn down first because
  // they reference the dropped columns.
  const legacyCols = await db.select<{ name: string }[]>(
    `SELECT name FROM pragma_table_info('base_entities')
       WHERE name IN ('type', 'payload', 'metadata')`,
  );
  if (legacyCols.length > 0) {
    await db.execute(`DROP TRIGGER IF EXISTS base_entities_ai;`);
    await db.execute(`DROP TRIGGER IF EXISTS base_entities_au;`);
    await db.execute(`DROP TRIGGER IF EXISTS base_entities_ad;`);
    await db.execute(`DROP TABLE IF EXISTS base_entities_fts;`);
    await db.execute(`DROP INDEX IF EXISTS idx_base_entities_type;`);
    await dropColumnIfExists(db, 'base_entities', 'type');
    await dropColumnIfExists(db, 'base_entities', 'payload');
    await dropColumnIfExists(db, 'base_entities', 'metadata');
  }

  // Indexes
  await db.execute(`CREATE INDEX IF NOT EXISTS idx_base_entities_parent ON base_entities(parent_id);`);
  await db.execute(`CREATE INDEX IF NOT EXISTS idx_base_entities_deleted ON base_entities(deleted_at);`);
  await db.execute(`CREATE INDEX IF NOT EXISTS idx_entity_aspects_entity ON entity_aspects(entity_id);`);
  await db.execute(`CREATE INDEX IF NOT EXISTS idx_entity_aspects_type ON entity_aspects(aspect_type);`);
  await db.execute(`CREATE INDEX IF NOT EXISTS idx_entity_aspects_tool ON entity_aspects(tool_instance_id);`);
  await db.execute(`CREATE INDEX IF NOT EXISTS idx_entity_aspects_deleted ON entity_aspects(deleted_at);`);
  await db.execute(
    `CREATE UNIQUE INDEX IF NOT EXISTS uniq_entity_aspects_scope
       ON entity_aspects(entity_id, aspect_type, IFNULL(tool_instance_id, ''));`,
  );
  await db.execute(`CREATE INDEX IF NOT EXISTS idx_entity_relations_from ON entity_relations(from_entity_id);`);
  await db.execute(`CREATE INDEX IF NOT EXISTS idx_entity_relations_to ON entity_relations(to_entity_id);`);
  await db.execute(`CREATE INDEX IF NOT EXISTS idx_entity_relations_kind ON entity_relations(kind);`);

  // FTS5 virtual table — Phase F: indexes the new core columns.
  await db.execute(`
    CREATE VIRTUAL TABLE IF NOT EXISTS base_entities_fts
    USING fts5(
      id UNINDEXED,
      title,
      description,
      tags,
      content='base_entities',
      content_rowid='rowid'
    );
  `);

  // Triggers to keep FTS in sync with the main table
  await db.execute(`
    CREATE TRIGGER IF NOT EXISTS base_entities_ai
    AFTER INSERT ON base_entities BEGIN
      INSERT INTO base_entities_fts(rowid, id, title, description, tags)
      VALUES (new.rowid, new.id, new.title, new.description, new.tags);
    END;
  `);

  await db.execute(`
    CREATE TRIGGER IF NOT EXISTS base_entities_ad
    AFTER DELETE ON base_entities BEGIN
      INSERT INTO base_entities_fts(base_entities_fts, rowid, id, title, description, tags)
      VALUES ('delete', old.rowid, old.id, old.title, old.description, old.tags);
    END;
  `);

  await db.execute(`
    CREATE TRIGGER IF NOT EXISTS base_entities_au
    AFTER UPDATE ON base_entities BEGIN
      INSERT INTO base_entities_fts(base_entities_fts, rowid, id, title, description, tags)
      VALUES ('delete', old.rowid, old.id, old.title, old.description, old.tags);
      INSERT INTO base_entities_fts(rowid, id, title, description, tags)
      VALUES (new.rowid, new.id, new.title, new.description, new.tags);
    END;
  `);

  // ── Phase I: sync tracking columns + sync_state KV + tombstones ───────────
  // Each sync-tracked row carries:
  //   revision         INTEGER NOT NULL DEFAULT 0   — server-assigned, 0 = local-only
  //   dirty            INTEGER NOT NULL DEFAULT 1   — 1 = needs push
  //   last_modified_by_device TEXT                  — device that wrote the row
  await ensureColumn(db, 'base_entities', 'revision',
    `\`revision\` integer NOT NULL DEFAULT 0`);
  await ensureColumn(db, 'base_entities', 'dirty',
    `\`dirty\` integer NOT NULL DEFAULT 1`);
  await ensureColumn(db, 'base_entities', 'last_modified_by_device',
    `\`last_modified_by_device\` text`);

  await ensureColumn(db, 'entity_aspects', 'revision',
    `\`revision\` integer NOT NULL DEFAULT 0`);
  await ensureColumn(db, 'entity_aspects', 'dirty',
    `\`dirty\` integer NOT NULL DEFAULT 1`);
  await ensureColumn(db, 'entity_aspects', 'last_modified_by_device',
    `\`last_modified_by_device\` text`);

  await ensureColumn(db, 'entity_relations', 'revision',
    `\`revision\` integer NOT NULL DEFAULT 0`);
  await ensureColumn(db, 'entity_relations', 'dirty',
    `\`dirty\` integer NOT NULL DEFAULT 1`);
  await ensureColumn(db, 'entity_relations', 'last_modified_by_device',
    `\`last_modified_by_device\` text`);

  // sync_state — per-server sync cursor and timestamps. There is at most
  // one row in normal operation (a single owner-server pairing), keyed by
  // server_url so the schema stays correct should a workspace ever be
  // re-targeted at a different backend.
  await db.execute(`
    CREATE TABLE IF NOT EXISTS sync_state (
      server_url           TEXT PRIMARY KEY NOT NULL,
      last_pull_revision   INTEGER NOT NULL DEFAULT 0,
      last_pulled_at       TEXT,
      last_pushed_at       TEXT,
      last_error           TEXT,
      updated_at           TEXT NOT NULL
    );
  `);

  // tombstones — local record of hard-deleted rows that need to be propagated
  // to the server on next push. (Soft deletes flow through deleted_at on the
  // owning table.) The (kind, id) primary key matches the server schema.
  await db.execute(`
    CREATE TABLE IF NOT EXISTS sync_tombstones (
      kind                 TEXT NOT NULL,
      id                   TEXT NOT NULL,
      revision             INTEGER NOT NULL DEFAULT 0,
      dirty                INTEGER NOT NULL DEFAULT 1,
      base_revision        INTEGER NOT NULL DEFAULT 0,
      deleted_at           TEXT NOT NULL,
      PRIMARY KEY (kind, id)
    );
  `);

  // ── Plan 04: conflicts, refused rows and local edit counter ───────────────
  // `edit_seq` goes up with every local change. A push only clears `dirty` if
  // the row still has the number that was sent.
  for (const table of ['base_entities', 'entity_aspects', 'entity_relations']) {
    await ensureColumn(db, table, 'edit_seq', `\`edit_seq\` integer NOT NULL DEFAULT 0`);
  }
  // ── Plan 05: tool instances are synced ────────────────────────────────────
  // `base_json` is the server's version, for merging field by field.
  for (const [column, ddl] of [
    ['updated_at', `\`updated_at\` text`],
    ['deleted_at', `\`deleted_at\` text`],
    ['revision', `\`revision\` integer NOT NULL DEFAULT 0`],
    ['dirty', `\`dirty\` integer NOT NULL DEFAULT 1`],
    ['edit_seq', `\`edit_seq\` integer NOT NULL DEFAULT 0`],
    ['base_json', `\`base_json\` text`],
  ] as const) {
    await ensureColumn(db, 'workspace_tools', column, ddl);
  }

  // ── Plan 06: uploads and downloads that are due ───────────────────────────
  await db.execute(`
    CREATE TABLE IF NOT EXISTS file_transfers (
      hash            TEXT NOT NULL,
      direction       TEXT NOT NULL,
      state           TEXT NOT NULL,
      server_url      TEXT NOT NULL DEFAULT '',
      attempts        INTEGER NOT NULL DEFAULT 0,
      next_attempt_at TEXT,
      last_error      TEXT,
      updated_at      TEXT NOT NULL,
      PRIMARY KEY (hash, direction)
    );
  `);

  // `remote_json` is NULL when the server deleted the row.
  await db.execute(`
    CREATE TABLE IF NOT EXISTS sync_conflicts (
      kind            TEXT NOT NULL,
      id              TEXT NOT NULL,
      remote_json     TEXT,
      remote_revision INTEGER NOT NULL,
      detected_at     TEXT NOT NULL,
      PRIMARY KEY (kind, id)
    );
  `);
  // Rows the server refused. Not sent again until `edit_seq` changes.
  await db.execute(`
    CREATE TABLE IF NOT EXISTS sync_rejected (
      kind     TEXT NOT NULL,
      id       TEXT NOT NULL,
      reason   TEXT NOT NULL,
      edit_seq INTEGER NOT NULL,
      PRIMARY KEY (kind, id)
    );
  `);
  await db.execute(`
    CREATE TABLE IF NOT EXISTS sync_meta (
      key   TEXT PRIMARY KEY NOT NULL,
      value TEXT NOT NULL
    );
  `);

  await db.execute(`CREATE INDEX IF NOT EXISTS idx_base_entities_dirty ON base_entities(dirty) WHERE dirty = 1;`);
  await db.execute(`CREATE INDEX IF NOT EXISTS idx_entity_aspects_dirty ON entity_aspects(dirty) WHERE dirty = 1;`);
  await db.execute(`CREATE INDEX IF NOT EXISTS idx_entity_relations_dirty ON entity_relations(dirty) WHERE dirty = 1;`);
  await db.execute(`CREATE INDEX IF NOT EXISTS idx_sync_tombstones_dirty ON sync_tombstones(dirty) WHERE dirty = 1;`);

  // ── Analytics sandbox indexes (Phase 1) ───────────────────────────────────
  await db.execute(`CREATE INDEX IF NOT EXISTS idx_raw_records_dataset ON analytics_raw_records(dataset_id);`);

  // ── Analytics axis config persistence ────────────────────────────────────
  await ensureColumn(db, 'analytics_datasets', 'axis_config', '`axis_config` TEXT');

  console.log('[db] Workspace migrations complete');
}

// ── FTS Search (workspace-scoped) ─────────────────────────────────────────────

/**
 * Perform an FTS5 full-text search across all base_entities in the current workspace.
 * Returns matching entity IDs ordered by rank.
 */
export async function ftsSearch(query: string): Promise<string[]> {
  const db = getWorkspaceDB();
  const safe = query.replace(/"/g, '""');
  const rows = await db.select<{ id: string }[]>(
    `SELECT id FROM base_entities_fts WHERE base_entities_fts MATCH ? ORDER BY rank LIMIT 50`,
    [`"${safe}"`],
  );
  return rows.map((r) => r.id);
}
