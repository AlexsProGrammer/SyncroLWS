import { t } from '@/i18n';
import type { HybridEntity } from '@syncrohws/shared-types';

/** Display title: the canvas name. */
export function getEntityTitle(entity: HybridEntity): string {
  return entity.core.title || 'Canvas';
}

export function getEntitySubtitle(entity: HybridEntity): string | undefined {
  return entity.aspects.some((a) => a.aspect_type === 'canvas_document') ? t('Drawing') : undefined;
}

export function init(): void {
  console.log('[module:canvas] initialised');
}
