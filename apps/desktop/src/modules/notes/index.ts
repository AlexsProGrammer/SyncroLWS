import { t } from '@/i18n';
import { reportError } from '@/core/feedback';
import { eventBus } from '@/core/events';
import { reconcileEntityLinks } from '@/core/links';
import { syncTextTags } from './textTags';
import type { HybridEntity, NoteAspectData } from '@syncrohws/shared-types';

function noteData(entity: HybridEntity): Partial<NoteAspectData> {
  return (entity.aspects.find((a) => a.aspect_type === 'note')?.data ?? {}) as Partial<NoteAspectData>;
}

/** Extract display title from a note hybrid entity. */
export function getEntityTitle(entity: HybridEntity): string {
  return entity.core.title || t('Untitled Note');
}

/** Extract subtitle from a note hybrid entity (first ~80 chars of content). */
export function getEntitySubtitle(entity: HybridEntity): string | undefined {
  if (entity.core.description) {
    const d = entity.core.description.trim();
    return d.length > 80 ? d.slice(0, 80) + '…' : d;
  }
  const data = noteData(entity);
  const md = typeof data.content_md === 'string' ? data.content_md : '';
  if (!md) return undefined;
  const plain = md.replace(/[#*_~`>\[\]()!|]/g, '').trim();
  return plain.length > 80 ? plain.slice(0, 80) + '…' : plain || undefined;
}

/**
 * Notes module — registers Event Bus listeners.
 *
 * Links: when a note or a description changes, the `wiki_link` relations of the
 * entry are written again (`core/links.ts`).
 */
export function init(): void {
  const reconcile = (id: string): void => {
    void reconcileEntityLinks(id).catch((err) => reportError(t('The links of the note were not updated'), err));
  };
  const onAspect = ({ aspect }: { aspect: { aspect_type: string; entity_id: string } }): void => {
    if (aspect.aspect_type !== 'note') return;
    reconcile(aspect.entity_id);
    void syncTextTags(aspect.entity_id).catch((err) => reportError(t('The tags of the note were not updated'), err));
  };

  eventBus.on('aspect:added', onAspect);
  eventBus.on('aspect:updated', onAspect);
  eventBus.on('core:updated', ({ core }) => reconcile(core.id));

  console.log('[module:notes] initialised');
}
