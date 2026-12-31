/**
 * What a share link may show. Everything that is not listed here is never sent,
 * so a new field stays private until somebody adds it.
 */
import { z } from 'zod';
import { richTextToHtml } from './portal-richtext';
import type { BaseEntityRow, EntityAspectRow, EntityRelationRow } from './db/schema';

const PORTAL_TYPES = [
  'note',
  'task',
  'calendar_event',
  'time_log',
  'file_attachment',
  'project',
  'habit',
  'bookmark',
] as const;
type PortalType = (typeof PORTAL_TYPES)[number];

export const ShareScopeSchema = z.object({
  types: z.array(z.enum(PORTAL_TYPES)).optional(),
  show_time: z.boolean().optional(),
  show_comments: z.boolean().optional(),
});

/** Used for links with an empty scope. */
const SAFE_TYPES: PortalType[] = ['note', 'task', 'calendar_event', 'file_attachment', 'project'];

const FIELDS: Record<PortalType, readonly string[]> = {
  note: ['content_md'],
  task: ['status', 'priority', 'due_date', 'column_id'],
  calendar_event: ['start', 'end', 'all_day', 'recurrence_rule', 'exdates', 'location'],
  time_log: ['start', 'end', 'duration_seconds', 'project'],
  file_attachment: ['hash', 'name', 'mime_type', 'size_bytes'],
  project: ['status', 'due_date'],
  habit: ['frequency', 'target_count', 'completions', 'archived'],
  bookmark: ['url', 'pinned', 'favicon_hash'],
};

/** Lists inside `data`, with the fields kept for each item. */
const LISTS: Partial<Record<PortalType, Record<string, readonly string[]>>> = {
  task: { labels: ['id', 'name', 'color'], checklist: ['id', 'text', 'checked'] },
  project: { milestones: ['id', 'label', 'done', 'due_date'] },
};
const COMMENT_FIELDS = ['id', 'author', 'text', 'created_at'];

export interface Visibility {
  types: Set<string>;
  showComments: boolean;
}

export function visibility(scope: unknown): Visibility {
  const parsed = ShareScopeSchema.safeParse(scope);
  const { types, show_time, show_comments } = parsed.success ? parsed.data : {};
  const visible = new Set<PortalType>(types ?? SAFE_TYPES);
  // Time entries need the explicit switch, whatever `types` says.
  if (show_time) visible.add('time_log');
  else visible.delete('time_log');
  return { types: visible, showComments: show_comments === true };
}

function pick(source: unknown, keys: readonly string[]): Record<string, unknown> {
  const object = (source ?? {}) as Record<string, unknown>;
  return Object.fromEntries(keys.filter((k) => k in object).map((k) => [k, object[k]]));
}

function filterData(type: PortalType, data: unknown, showComments: boolean) {
  const out = pick(data, FIELDS[type]);
  if (type === 'note') {
    const html = richTextToHtml((data as Record<string, unknown> | null)?.['content_json']);
    if (html !== null) out['content_html'] = html;
  }
  const lists = { ...LISTS[type] };
  if (type === 'task' && showComments) lists['comments'] = COMMENT_FIELDS;
  for (const [key, fields] of Object.entries(lists)) {
    const value = (data as Record<string, unknown> | null)?.[key];
    if (Array.isArray(value)) out[key] = value.map((item) => pick(item, fields));
  }
  return out;
}

export function filterPortalData(
  share: { scope: unknown; parent_entity_id: string | null },
  cores: BaseEntityRow[],
  aspects: EntityAspectRow[],
  relations: EntityRelationRow[],
) {
  const { types, showComments } = visibility(share.scope);
  const coreIds = new Set(cores.map((c) => c.id));
  const shown = aspects.filter((a) => coreIds.has(a.entity_id) && types.has(a.aspect_type));
  // An entry without any visible aspect is not sent: its title alone could
  // reveal, for example, a time entry.
  const visible = new Set(shown.map((a) => a.entity_id));
  if (share.parent_entity_id && coreIds.has(share.parent_entity_id)) {
    visible.add(share.parent_entity_id);
  }

  return {
    cores: cores
      .filter((c) => visible.has(c.id))
      .map((c) => ({
        id: c.id,
        title: c.title,
        description: c.description,
        color: c.color,
        icon: c.icon,
        tags: c.tags,
        parent_id: c.parent_id && visible.has(c.parent_id) ? c.parent_id : null,
        created_at: c.created_at,
        updated_at: c.updated_at,
      })),
    aspects: shown.map((a) => ({
      id: a.id,
      entity_id: a.entity_id,
      aspect_type: a.aspect_type,
      data: filterData(a.aspect_type as PortalType, a.data, showComments),
    })),
    relations: relations
      .filter((r) => visible.has(r.from_entity_id) && visible.has(r.to_entity_id))
      .map((r) => ({
        id: r.id,
        from_entity_id: r.from_entity_id,
        to_entity_id: r.to_entity_id,
        kind: r.kind,
      })),
  };
}
