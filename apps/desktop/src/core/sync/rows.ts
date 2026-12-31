/** How synced rows look in the local database and on the wire. */
import type { SyncAspect, SyncCore, SyncRelation } from '@syncrohws/shared-types';
import type { Statement } from '../db';

export type RowKind = 'core' | 'aspect' | 'relation';
export type RemoteRow = SyncCore | SyncAspect | SyncRelation;

export const TABLES: Record<RowKind, string> = {
  core: 'base_entities',
  aspect: 'entity_aspects',
  relation: 'entity_relations',
};

/** A row as SQLite returns it. */
export type LocalRow = Record<string, unknown> & {
  id: string;
  revision: number;
  dirty: number;
  edit_seq: number;
};

/** Column → value of a server row, and which columns an update may change. */
function columnsOf(kind: RowKind, row: RemoteRow) {
  if (kind === 'core') {
    const c = row as SyncCore;
    return {
      fixed: { id: c.id, created_at: c.created_at },
      changing: {
        title: c.title,
        description: c.description,
        description_json: c.description_json ?? null,
        color: c.color,
        icon: c.icon,
        tags: JSON.stringify(c.tags),
        parent_id: c.parent_id,
        updated_at: c.updated_at,
        deleted_at: c.deleted_at,
      },
    };
  }
  if (kind === 'aspect') {
    const a = row as SyncAspect;
    return {
      fixed: {
        id: a.id,
        entity_id: a.entity_id,
        aspect_type: a.aspect_type,
        created_at: a.created_at,
      },
      changing: {
        data: JSON.stringify(a.data),
        tool_instance_id: a.tool_instance_id,
        sort_order: a.sort_order,
        updated_at: a.updated_at,
        deleted_at: a.deleted_at,
      },
    };
  }
  const r = row as SyncRelation;
  return {
    fixed: {
      id: r.id,
      from_entity_id: r.from_entity_id,
      to_entity_id: r.to_entity_id,
      kind: r.kind,
      created_at: r.created_at,
    },
    changing: { metadata: JSON.stringify(r.metadata) },
  };
}

/**
 * Write a server row. With `guarded`, a row with unsent changes (an edit or a
 * delete) stays as it is, whatever happened since it was last read.
 */
export function upsert(kind: RowKind, row: RemoteRow, guarded: boolean): Statement {
  const table = TABLES[kind];
  const { fixed, changing } = columnsOf(kind, row);
  const values: Record<string, unknown> = {
    ...fixed,
    ...changing,
    revision: row.revision,
    dirty: 0,
  };
  const columns = Object.keys(values);
  const params = Object.values(values);

  const conditions = ['1 = 1'];
  if (guarded) {
    conditions.push(
      `NOT EXISTS (SELECT 1 FROM sync_tombstones WHERE kind = ? AND id = ? AND dirty = 1)`,
    );
    params.push(kind, row.id);
    if (kind === 'aspect') {
      // The local unique index allows one aspect of a type per entry and tool.
      const a = row as SyncAspect;
      conditions.push(
        `NOT EXISTS (SELECT 1 FROM entity_aspects WHERE id <> ? AND entity_id = ?
           AND aspect_type = ? AND IFNULL(tool_instance_id, '') = ?)`,
      );
      params.push(a.id, a.entity_id, a.aspect_type, a.tool_instance_id ?? '');
    }
  }

  const updates = [...Object.keys(changing), 'revision', 'dirty'];
  return {
    sql: `INSERT INTO ${table} (${columns.join(', ')})
          SELECT ${columns.map(() => '?').join(', ')} WHERE ${conditions.join(' AND ')}
          ON CONFLICT(id) DO UPDATE SET
            ${updates.map((c) => `${c} = excluded.${c}`).join(', ')}
          ${guarded ? `WHERE ${table}.dirty = 0 AND excluded.revision >= ${table}.revision` : ''}`,
    params,
  };
}

/** JSON with sorted keys: the server's `jsonb` does not keep their order. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function parsed(value: unknown): unknown {
  if (typeof value !== 'string') return value ?? null;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

/** Would the user see a difference? Timestamps and revisions do not count. */
export function sameContent(kind: RowKind, local: LocalRow, remote: RemoteRow): boolean {
  const { changing } = columnsOf(kind, remote);
  return Object.entries(changing).every(([column, value]) => {
    if (column === 'updated_at') return true;
    // Two deletions at different times are the same deletion.
    if (column === 'deleted_at') return !local[column] === !value;
    return canonical(parsed(local[column])) === canonical(parsed(value));
  });
}

/** A local row in the shape of the wire format. */
export function fromLocal(kind: RowKind, row: LocalRow): Record<string, unknown> {
  const { dirty: _dirty, edit_seq: _seq, last_modified_by_device: _device, ...rest } = row;
  if (kind === 'core') return { ...rest, tags: parsed(row['tags']) };
  if (kind === 'aspect') return { ...rest, data: parsed(row['data']) };
  return { ...rest, metadata: parsed(row['metadata']) };
}

export async function readRow(
  db: { select<T>(sql: string, params?: unknown[]): Promise<T> },
  kind: RowKind,
  id: string,
): Promise<LocalRow | null> {
  const rows = await db.select<LocalRow[]>(`SELECT * FROM ${TABLES[kind]} WHERE id = ?`, [id]);
  return rows[0] ?? null;
}
