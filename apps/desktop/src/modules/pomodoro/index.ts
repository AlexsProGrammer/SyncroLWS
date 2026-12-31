import { t } from '@/i18n';
import { eventBus } from '@/core/events';
import { beep, notify } from '@/core/notify';
import { usePomodoroStore } from '@/store/pomodoroStore';
import type { HybridEntity } from '@syncrohws/shared-types';

function pomodoroData(entity: HybridEntity): Record<string, unknown> {
  return (entity.aspects.find((a) => a.aspect_type === 'pomodoro_session')?.data ?? {}) as Record<string, unknown>;
}

/** Extract display title from a pomodoro hybrid entity. */
export function getEntityTitle(entity: HybridEntity): string {
  if (entity.core.title) return entity.core.title;
  const data = pomodoroData(entity);
  return (typeof data['label'] === 'string' && data['label']) || t('Pomodoro Session');
}

/** Extract subtitle from a pomodoro hybrid entity. */
export function getEntitySubtitle(entity: HybridEntity): string | undefined {
  const data = pomodoroData(entity);
  const parts: string[] = [];
  if (typeof data['phase'] === 'string') parts.push(data['phase'].replace('_', ' '));
  if (typeof data['completed_sessions'] === 'number') {
    parts.push(`${data['completed_sessions']} sessions`);
  }
  return parts.length ? parts.join(' · ') : undefined;
}

/**
 * Pomodoro module — listens for pomodoro events and triggers notifications.
 */
export function init(): void {
  eventBus.on('pomodoro:completed', ({ phase, label }) => {
    const msg =
      phase === 'focus'
        ? `${t('Focus session complete! Time for a break.')}${label ? ` (${label})` : ''}`
        : t('Break is over — time to focus!');

    if (usePomodoroStore.getState().config.sound) beep();
    void notify(t('Focus Timer'), msg);
  });

  console.log('[module:pomodoro] initialised');
}
