/** Everything the project page shows, read again after a change. */
import { t } from '@/i18n';
import { reportError } from '@/core/feedback';
import * as React from 'react';
import { eventBus } from '@/core/events';
import { getEntity } from '@/core/entityStore';
import { listProjectEntries } from '@/core/projects';
import { isTaskDone } from '@/core/tasks';
import { trackedLogs, type TrackedLog } from '@/core/tracking';
import { getCalendarSources, type CalendarItem } from '@/registry/capabilities';
import { localDateKey } from '@/lib/date';
import type { AspectType, HybridEntity, ProjectAspectData } from '@syncrohws/shared-types';

export interface ProjectData {
  project: HybridEntity;
  entries: HybridEntity[];
  logs: TrackedLog[];
  calendar: CalendarItem[];
}

export const aspectOf = (entity: HybridEntity, type: AspectType) =>
  entity.aspects.find((a) => a.aspect_type === type);

export async function loadProject(projectId: string): Promise<ProjectData | null> {
  const project = await getEntity(projectId);
  if (!project) return null;
  const entries = await listProjectEntries(projectId);
  const logs = (await trackedLogs([projectId])).get(projectId) ?? [];
  const members = new Set([projectId, ...entries.map((e) => e.core.id)]);
  const year = 365 * 86_400_000;
  const [from, to] = [new Date(Date.now() - year), new Date(Date.now() + year)];
  const calendar: CalendarItem[] = [];
  for (const source of getCalendarSources()) {
    // Tracked time has its own tab.
    if (source.id === 'time-logs') continue;
    try {
      calendar.push(...(await source.list(from, to)).filter((i) => members.has(i.entityId)));
    } catch (err) {
      reportError(t('A calendar could not be read'), err);
    }
  }
  calendar.sort((a, b) => a.start.localeCompare(b.start));
  return { project, entries, logs, calendar };
}

export function summarise({ project, entries, logs }: ProjectData) {
  const tasks = entries.filter((e) => aspectOf(e, 'task'));
  const done = tasks.filter((e) => isTaskDone(aspectOf(e, 'task')!.data));
  const open = tasks.filter((e) => !done.includes(e));
  const today = localDateKey();
  const overdue = open.filter((e) => {
    const due = aspectOf(e, 'task')!.data['due_date'] as string | null;
    return !!due && localDateKey(new Date(due)) < today;
  });
  const milestones = (aspectOf(project, 'project')?.data as Partial<ProjectAspectData> | undefined)?.milestones ?? [];
  return {
    tasks: tasks.length,
    done: done.length,
    open: open.length,
    overdue: overdue.length,
    milestones: milestones.length,
    milestonesDone: milestones.filter((m) => m.done).length,
    seconds: logs.reduce((sum, l) => sum + l.seconds, 0),
    latest: [...entries].sort((a, b) => b.core.updated_at.localeCompare(a.core.updated_at)).slice(0, 8),
  };
}

export function useProjectData(projectId: string): ProjectData | null {
  const [data, setData] = React.useState<ProjectData | null>(null);
  React.useEffect(() => {
    let stale = false;
    let pending: ReturnType<typeof setTimeout> | null = null;
    const load = (): void =>
      void loadProject(projectId)
        .then((next) => !stale && setData(next))
        .catch((err) => reportError(t('The project could not be loaded'), err));
    const changed = (): void => {
      pending ??= setTimeout(() => {
        pending = null;
        load();
      }, 100);
    };
    load();
    const events = ['core:created', 'core:updated', 'core:deleted', 'aspect:added', 'aspect:updated', 'aspect:removed', 'relation:added', 'relation:removed', 'sync:applied'] as const;
    for (const e of events) eventBus.on(e, changed);
    return () => {
      stale = true;
      if (pending) clearTimeout(pending);
      for (const e of events) eventBus.off(e, changed);
    };
  }, [projectId]);
  return data;
}
