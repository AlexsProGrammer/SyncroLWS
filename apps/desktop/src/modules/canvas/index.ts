import type { HybridEntity } from '@syncrohws/shared-types';

export { CanvasView } from './CanvasView';

/** Display title: the canvas name. */
export function getEntityTitle(entity: HybridEntity): string {
  return entity.core.title || 'Canvas';
}

export function getEntitySubtitle(entity: HybridEntity): string | undefined {
  return entity.aspects.some((a) => a.aspect_type === 'canvas_document') ? 'Drawing' : undefined;
}

export function init(): void {
  console.log('[module:canvas] initialised');
}
