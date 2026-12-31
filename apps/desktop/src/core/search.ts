/**
 * Full-text search over entries, including the text in their aspects.
 *
 * `entity_search` is derived data, kept up to date by triggers. Its rowids come
 * from `entity_search_ids`, so that one entry is found without a scan.
 */
import type Database from '@tauri-apps/plugin-sql';

/** Bump to fill the table again after a change to what it holds. */
const VERSION = '1';

/** Aspects that are not something a user looks for. */
const INTERNAL = `(a.aspect_type IN ('canvas_shape', 'canvas_document', 'analytics_config')
  OR (a.aspect_type = 'pomodoro_session'
      AND json_extract(a.data, '$.phase') IN ('short_break', 'long_break')))`;

/** Entries made of nothing but internal aspects are left out. */
export const SEARCHABLE = `b.deleted_at IS NULL AND (
  NOT EXISTS (SELECT 1 FROM entity_aspects a WHERE a.entity_id = b.id AND a.deleted_at IS NULL)
  OR EXISTS (SELECT 1 FROM entity_aspects a WHERE a.entity_id = b.id AND a.deleted_at IS NULL AND NOT ${INTERNAL}))`;

/** Note text, bookmark address, file name, checklist, comments and milestones. */
function bodyOf(entity: string): string {
  const live = `a.entity_id = ${entity} AND a.deleted_at IS NULL`;
  const data = `CASE WHEN json_valid(a.data) THEN a.data ELSE '{}' END`;
  const field = (path: string) =>
    `SELECT json_extract(${data}, '${path}') AS t FROM entity_aspects a WHERE ${live}`;
  const list = (path: string, key: string) =>
    `SELECT json_extract(j.value, '${key}') FROM entity_aspects a, json_each(${data}, '${path}') j
      WHERE ${live} AND j.type = 'object'`;
  return `(SELECT group_concat(t, ' ') FROM (
    ${[
      field('$.content_md'),
      field('$.url'),
      field('$.name'),
      list('$.checklist', '$.text'),
      list('$.comments', '$.text'),
      list('$.milestones', '$.label'),
    ].join(' UNION ALL ')}))`;
}

/**
 * Statements that rebuild the row of one entry. No `OR IGNORE`: the conflict
 * rule of the statement that fired the trigger would replace it.
 */
function refresh(entity: string): string {
  const rowid = `(SELECT rowid FROM entity_search_ids WHERE entity_id = ${entity})`;
  return `
    INSERT INTO entity_search_ids (entity_id)
    SELECT ${entity} WHERE NOT EXISTS (SELECT 1 FROM entity_search_ids WHERE entity_id = ${entity});
    DELETE FROM entity_search WHERE rowid = ${rowid};
    INSERT INTO entity_search (rowid, entity_id, title, description, tags, body)
    SELECT ${rowid}, b.id, b.title, b.description, b.tags, ${bodyOf('b.id')}
      FROM base_entities b WHERE b.id = ${entity};`;
}

const TRIGGERS: [string, string, string][] = [
  ['entity_search_bi', 'AFTER INSERT ON base_entities', 'new.id'],
  ['entity_search_bu', 'AFTER UPDATE OF title, description, tags ON base_entities', 'new.id'],
  ['entity_search_bd', 'AFTER DELETE ON base_entities', 'old.id'],
  ['entity_search_ai', 'AFTER INSERT ON entity_aspects', 'new.entity_id'],
  ['entity_search_au', 'AFTER UPDATE OF data, deleted_at, entity_id ON entity_aspects', 'new.entity_id'],
  ['entity_search_ad', 'AFTER DELETE ON entity_aspects', 'old.entity_id'],
];

/** Safe to run on every start. Needs `sync_meta`. */
export async function ensureSearchIndex(db: Database): Promise<void> {
  await db.execute(
    `CREATE TABLE IF NOT EXISTS entity_search_ids (rowid INTEGER PRIMARY KEY, entity_id TEXT NOT NULL UNIQUE)`,
  );
  await db.execute(
    `CREATE VIRTUAL TABLE IF NOT EXISTS entity_search USING fts5(
       entity_id UNINDEXED, title, description, tags, body,
       tokenize = 'unicode61 remove_diacritics 2')`,
  );
  for (const [name, when, entity] of TRIGGERS) {
    await db.execute(`CREATE TRIGGER IF NOT EXISTS ${name} ${when} BEGIN ${refresh(entity)} END`);
  }

  const [filled] = await db.select<{ value: string }[]>(
    `SELECT value FROM sync_meta WHERE key = 'search_index'`,
  );
  if (filled?.value === VERSION) return;
  await db.execute(`INSERT OR IGNORE INTO entity_search_ids (entity_id) SELECT id FROM base_entities`);
  await db.execute(`DELETE FROM entity_search`);
  await db.execute(
    `INSERT INTO entity_search (rowid, entity_id, title, description, tags, body)
     SELECT i.rowid, b.id, b.title, b.description, b.tags, ${bodyOf('b.id')}
       FROM base_entities b JOIN entity_search_ids i ON i.entity_id = b.id`,
  );
  await db.execute(`INSERT OR REPLACE INTO sync_meta (key, value) VALUES ('search_index', ?)`, [VERSION]);
}

/** Around a match in a snippet. Control characters do not occur in text. */
export const MARK_START = '\u0002';
export const MARK_END = '\u0003';

export const MAX_RESULTS = 500;

/** Every word as a prefix; all of them must occur, in any order. */
export function matchExpression(query: string): string {
  return query
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map((word) => `"${word}"*`)
    .join(' ');
}

export interface SearchFilters {
  /** The entry has at least one of these tags. */
  tags?: string[];
  /** … and at least one of these aspects. */
  aspectTypes?: string[];
  limit?: number;
}

export interface SearchMatch {
  id: string;
  /** Text around the match, marked with `MARK_START` and `MARK_END`. */
  snippet: string | null;
}

/**
 * Entries matching the words and filters. Without words, the filters alone
 * apply to all entries, newest first. Without either, nothing.
 */
export async function searchEntries(
  db: Database,
  query: string,
  filters: SearchFilters = {},
): Promise<SearchMatch[]> {
  const match = matchExpression(query);
  const { tags = [], aspectTypes = [], limit = 50 } = filters;
  if (!match && (query.trim() || (tags.length === 0 && aspectTypes.length === 0))) return [];

  const where = [SEARCHABLE];
  const params: unknown[] = [];
  const marks = (values: string[]) => values.map(() => '?').join(', ');
  if (match) {
    where.unshift(`entity_search MATCH ?`);
    params.push(match);
  }
  if (tags.length > 0) {
    where.push(`EXISTS (SELECT 1 FROM json_each(b.tags) t WHERE t.value IN (${marks(tags)}))`);
    params.push(...tags);
  }
  if (aspectTypes.length > 0) {
    where.push(
      `EXISTS (SELECT 1 FROM entity_aspects a WHERE a.entity_id = b.id AND a.deleted_at IS NULL
         AND a.aspect_type IN (${marks(aspectTypes)}))`,
    );
    params.push(...aspectTypes);
  }
  params.push(limit);

  return db.select<SearchMatch[]>(
    match
      ? `SELECT b.id AS id, snippet(entity_search, -1, char(2), char(3), '…', 12) AS snippet
           FROM entity_search JOIN base_entities b ON b.id = entity_search.entity_id
          WHERE ${where.join(' AND ')} ORDER BY rank LIMIT ?`
      : `SELECT b.id AS id, NULL AS snippet FROM base_entities b
          WHERE ${where.join(' AND ')} ORDER BY b.updated_at DESC LIMIT ?`,
    params,
  );
}
