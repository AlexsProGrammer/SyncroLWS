/** Project, tracked time and time block of each card, in a few queries for all. */
import { t } from '@/i18n';
import { reportError } from '@/core/feedback';
import * as React from 'react';
import { eventBus } from '@/core/events';
import { listByAspect } from '@/core/entityStore';
import { loadTree, projectIn } from '@/core/projects';
import { trackedSeconds } from '@/core/tracking';
import type { CardFacts, KanbanTaskItem } from './KanbanCard';

export function useCardFacts(tasks: KanbanTaskItem[]): Map<string, CardFacts> {
  const [facts, setFacts] = React.useState(new Map<string, CardFacts>());
  const [version, setVersion] = React.useState(0);

  React.useEffect(() => {
    let pending: ReturnType<typeof setTimeout> | null = null;
    // Several changes in a row lead to one recalculation.
    const changed = (): void => {
      pending ??= setTimeout(() => {
        pending = null;
        setVersion((v) => v + 1);
      }, 200);
    };
    const events = ['core:created', 'core:updated', 'core:deleted', 'aspect:added', 'aspect:updated', 'aspect:removed', 'relation:added', 'sync:applied'] as const;
    for (const e of events) eventBus.on(e, changed);
    return () => {
      if (pending) clearTimeout(pending);
      for (const e of events) eventBus.off(e, changed);
    };
  }, []);

  // Recalculated when cards come or go, or something changed; not for a drag.
  const ids = tasks.map((t) => t.core.id).join();
  React.useEffect(() => {
    let stale = false;
    void (async () => {
      const list = ids ? ids.split(',') : [];
      const tree = await loadTree();
      const seconds = await trackedSeconds(list);
      const blocks = new Map((await listByAspect('calendar_event')).map((r) => [r.core.id, r.aspect.data['start'] as string]));
      const names = new Map((await listByAspect('project')).map((r) => [r.core.id, r.core.title]));
      if (stale) return;
      setFacts(
        new Map(
          list.map((id) => {
            const projectId = projectIn(tree, id);
            return [
              id,
              { projectId, projectName: projectId ? names.get(projectId) : undefined, seconds: seconds.get(id) ?? 0, planned: blocks.get(id) },
            ];
          }),
        ),
      );
    })().catch((err) => reportError(t('The card details could not be loaded'), err));
    return () => {
      stale = true;
    };
  }, [ids, version]);

  return facts;
}
