/** "Start timer" for an entry. Every tool that offers it uses the same one. */
import { t } from '@/i18n';
import { Play } from 'lucide-react';
import type { EntityAction } from '@/registry/capabilities';
import { useTimerStore } from '@/store/timerStore';
import type { AspectType } from '@syncrohws/shared-types';

export function startTimerAction(aspectType: AspectType): EntityAction {
  return {
    id: 'start-timer',
    get label() { return t('Start timer'); },
    icon: Play,
    appliesTo: (entity) => entity.aspects.some((a) => a.aspect_type === aspectType),
    run: async (entity) => {
      await useTimerStore.getState().start({ sourceId: entity.core.id });
    },
  };
}
