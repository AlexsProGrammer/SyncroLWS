/**
 * Links between entries: `[[…]]` in text, the list of links of an entry, and the
 * search behind "link to…". A link in text stores the id of its target, so that
 * renaming does not break it.
 */
import { ftsSearch, getWorkspaceDB } from './db';
import {
  getEntities,
  getEntity,
  listRelations,
  reconcileWikiLinks,
  updateAspect,
  updateCore,
} from './entityStore';
import { eventBus } from './events';
import type { AspectType, EntityRelation, HybridEntity } from '@syncrohws/shared-types';

interface DocNode {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: unknown[];
  content?: DocNode[];
}

function parseDoc(json: unknown): DocNode | null {
  if (typeof json !== 'string' || !json) return null;
  try {
    const doc = JSON.parse(json) as DocNode;
    return doc?.type === 'doc' ? doc : null;
  } catch {
    return null;
  }
}

/** The ids of the stored links, and the text around them. */
function read(doc: DocNode): { ids: string[]; text: string } {
  const ids: string[] = [];
  let text = '';
  const walk = (node: DocNode): void => {
    if (node.type === 'entityLink' && typeof node.attrs?.['id'] === 'string') ids.push(node.attrs['id']);
    if (node.text) text += node.text;
    node.content?.forEach(walk);
    if (node.type !== 'text') text += '\n';
  };
  walk(doc);
  return { ids, text };
}

/** Write the `wiki_link` relations of an entry from its note and description. */
export async function reconcileEntityLinks(entityId: string): Promise<void> {
  const entity = await getEntity(entityId);
  if (!entity) return;
  const note = entity.aspects.find((a) => a.aspect_type === 'note')?.data ?? {};
  const sources = [
    [note['content_json'], note['content_md']],
    [entity.core.description_json, entity.core.description],
  ];
  const ids: string[] = [];
  const texts: string[] = [];
  for (const [json, md] of sources) {
    const doc = parseDoc(json);
    if (doc) {
      const found = read(doc);
      ids.push(...found.ids);
      texts.push(found.text);
    } else if (typeof md === 'string') texts.push(md);
  }
  await reconcileWikiLinks(entityId, texts.join('\n'), ids);
}

// ── Titles ───────────────────────────────────────────────────────────────────

/** Entries by lower-case title. More than one id makes a link unclear. */
export async function titleIndex(): Promise<Map<string, string[]>> {
  const rows = await getWorkspaceDB().select<{ id: string; title: string }[]>(
    `SELECT id, title FROM base_entities WHERE deleted_at IS NULL AND title <> ''`,
  );
  const index = new Map<string, string[]>();
  for (const { id, title } of rows) {
    const key = title.trim().toLocaleLowerCase();
    index.set(key, [...(index.get(key) ?? []), id]);
  }
  return index;
}

/**
 * Turn `[[Title]]` in the text of a stored document into links with an id, where
 * exactly one entry has that title. Returns null if nothing changes.
 */
export function convertWikiLinks(json: unknown, titles: Map<string, string[]>): string | null {
  const doc = parseDoc(json);
  if (!doc) return null;
  let changed = false;
  const walk = (node: DocNode): DocNode[] => {
    // Code is shown as written.
    if (node.type === 'codeBlock') return [node];
    if (node.text !== undefined) {
      const parts: DocNode[] = [];
      let at = 0;
      for (const match of node.text.matchAll(/\[\[([^\]]+)]]/g)) {
        const label = match[1]!.trim();
        const ids = titles.get(label.toLocaleLowerCase());
        if (ids?.length !== 1) continue;
        changed = true;
        if (match.index > at) parts.push({ ...node, text: node.text.slice(at, match.index) });
        parts.push({ type: 'entityLink', attrs: { id: ids[0], label } });
        at = match.index + match[0].length;
      }
      if (parts.length === 0) return [node];
      if (at < node.text.length) parts.push({ ...node, text: node.text.slice(at) });
      return parts;
    }
    return [node.content ? { ...node, content: node.content.flatMap(walk) } : node];
  };
  const next = walk(doc)[0]!;
  return changed ? JSON.stringify(next) : null;
}

/** Old documents whose `[[Title]]` can be turned into a link. */
export async function findOldWikiLinks() {
  const db = getWorkspaceDB();
  const titles = await titleIndex();
  const notes = await db.select<{ id: string; entity_id: string; json: string }[]>(
    `SELECT a.id AS id, a.entity_id AS entity_id, json_extract(a.data, '$.content_json') AS json
       FROM entity_aspects a JOIN base_entities b ON b.id = a.entity_id AND b.deleted_at IS NULL
      WHERE a.aspect_type = 'note' AND a.deleted_at IS NULL AND json_extract(a.data, '$.content_json') LIKE '%[[%'`,
  );
  const cores = await db.select<{ id: string; json: string }[]>(
    `SELECT id, description_json AS json FROM base_entities
      WHERE deleted_at IS NULL AND description_json LIKE '%[[%'`,
  );
  return [
    ...notes.flatMap((n) => {
      const next = convertWikiLinks(n.json, titles);
      return next ? [() => updateAspect(n.id, { data: { content_json: next } })] : [];
    }),
    ...cores.flatMap((c) => {
      const next = convertWikiLinks(c.json, titles);
      return next ? [() => updateCore(c.id, { description_json: next })] : [];
    }),
  ] as (() => Promise<unknown>)[];
}

// ── Opening and finding ──────────────────────────────────────────────────────

/** Open an entry on a tab it really has. */
export async function openEntry(id: string): Promise<void> {
  const entity = await getEntity(id);
  if (!entity) return;
  eventBus.emit('nav:open-detail-sheet', { id, initialAspectType: entity.aspects[0]?.aspect_type });
}

/** Entries matching the words; without words, the latest ones. */
export async function searchTargets(query: string, type?: AspectType, limit = 20): Promise<HybridEntity[]> {
  if (query.trim()) {
    const matches = await ftsSearch(query, { aspectTypes: type ? [type] : [], limit });
    return getEntities(matches.map((m) => m.id));
  }
  const rows = await getWorkspaceDB().select<{ id: string }[]>(
    `SELECT b.id AS id FROM base_entities b
      WHERE b.deleted_at IS NULL AND EXISTS (SELECT 1 FROM entity_aspects a
             WHERE a.entity_id = b.id AND a.deleted_at IS NULL
               AND a.aspect_type NOT IN ('canvas_shape', 'canvas_document', 'analytics_config')
               AND (? = '' OR a.aspect_type = ?))
      ORDER BY b.updated_at DESC LIMIT ?`,
    [type ?? '', type ?? '', limit],
  );
  return getEntities(rows.map((r) => r.id));
}

export interface EntryLink {
  relation: EntityRelation;
  other: HybridEntity;
}

export async function loadLinks(entityId: string): Promise<{ to: EntryLink[]; from: EntryLink[] }> {
  const relations = await listRelations(entityId);
  const otherOf = (r: EntityRelation) => (r.from_entity_id === entityId ? r.to_entity_id : r.from_entity_id);
  const others = new Map(
    (await getEntities([...new Set(relations.map(otherOf))])).map((e) => [e.core.id, e]),
  );
  const links = relations.flatMap((relation) => {
    const other = others.get(otherOf(relation));
    return other ? [{ relation, other }] : [];
  });
  return {
    to: links.filter((l) => l.relation.from_entity_id === entityId),
    from: links.filter((l) => l.relation.from_entity_id !== entityId),
  };
}
