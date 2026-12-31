/** `#tags` written in a note become tags of the entry, and go when the text loses them. */
import { getEntity, updateAspect, updateCore } from '@/core/entityStore';
import type { NoteAspectData } from '@syncrohws/shared-types';

interface DocNode {
  type?: string;
  text?: string;
  marks?: { type: string }[];
  content?: DocNode[];
}

const TAG = /(?<=^|[\s(])#(\p{L}[\p{L}\p{N}_-]*)/gu;

/** Tags in the text of a note; code is not text. */
export function tagsIn(contentJson: string | undefined): string[] {
  const found = new Map<string, string>();
  const walk = (node: DocNode): void => {
    if (node.type === 'codeBlock') return;
    if (node.text && !node.marks?.some((m) => m.type === 'code')) {
      for (const [, tag] of node.text.matchAll(TAG)) found.set(tag!.toLocaleLowerCase(), tag!);
    }
    node.content?.forEach(walk);
  };
  try {
    walk(JSON.parse(contentJson || '{}') as DocNode);
  } catch {
    /* not a document */
  }
  return [...found.values()];
}

/** The entry's tags after the text changed from `before` to `now`; tags added by hand stay. */
export function mergeTags(tags: string[], before: string[], now: string[]): string[] {
  const merged = tags.filter((tag) => !before.includes(tag) || now.includes(tag));
  const have = new Set(merged.map((tag) => tag.toLocaleLowerCase()));
  return [...merged, ...now.filter((tag) => !have.has(tag.toLocaleLowerCase()))];
}

export async function syncTextTags(entityId: string): Promise<void> {
  const entity = await getEntity(entityId);
  const note = entity?.aspects.find((a) => a.aspect_type === 'note');
  if (!entity || !note) return;
  const data = note.data as Partial<NoteAspectData>;
  const before = data.text_tags ?? [];
  const now = tagsIn(data.content_json);
  if (before.join('\n') === now.join('\n')) return;
  const tags = mergeTags(entity.core.tags, before, now);
  if (tags.join('\n') !== entity.core.tags.join('\n')) await updateCore(entityId, { tags });
  await updateAspect(note.id, { data: { text_tags: now } });
}
