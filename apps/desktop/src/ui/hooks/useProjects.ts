import { t } from '@/i18n';
import { reportError } from '@/core/feedback';
import * as React from 'react';
import { eventBus } from '@/core/events';
import { listProjects, type ProjectRef } from '@/core/projects';

/**
 * The projects to choose from, kept current. Archived ones are left out, except
 * `keep`, the one that is chosen already.
 */
export function useProjects(keep?: string | null): ProjectRef[] {
  const [projects, setProjects] = React.useState<ProjectRef[]>([]);
  React.useEffect(() => {
    let stale = false;
    const load = (): void =>
      void listProjects()
        .then((list) => !stale && setProjects(list))
        .catch((err) => reportError(t('The projects could not be loaded'), err));
    load();
    const events = ['core:created', 'core:updated', 'core:deleted', 'aspect:added', 'aspect:updated', 'aspect:removed', 'sync:applied'] as const;
    for (const e of events) eventBus.on(e, load);
    return () => {
      stale = true;
      for (const e of events) eventBus.off(e, load);
    };
  }, []);
  return React.useMemo(() => projects.filter((p) => !p.archived || p.id === keep), [projects, keep]);
}
