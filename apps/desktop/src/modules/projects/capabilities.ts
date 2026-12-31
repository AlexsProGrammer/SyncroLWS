import { t } from '@/i18n';
import type { CalendarItem, ToolCapabilities } from '@/registry/capabilities';
import { listByAspect, updateAspect } from '@/core/entityStore';
import { createProject } from '@/core/projects';
import { startTimerAction } from '@/core/timerAction';
import { localDateKey } from '@/lib/date';
import type { ProjectAspectData } from '@syncrohws/shared-types';

export const capabilities: ToolCapabilities = {
  quickCreate: {
    get label() { return t('Project'); },
    aspectType: 'project',
    create: (text) => createProject(text),
  },

  actions: [startTimerAction('project')],

  calendarSource: {
    id: 'project-dates',
    get label() { return t('Project dates'); },
    color: '#f97316',
    list: async () =>
      (await listByAspect('project')).flatMap((row) => {
        const data = row.aspect.data as Partial<ProjectAspectData>;
        const item = (id: string, title: string, date: string, done?: boolean): CalendarItem => ({
          id,
          entityId: row.core.id,
          aspectType: 'project',
          title,
          start: localDateKey(new Date(date)),
          allDay: true,
          color: '#f97316',
          movable: true,
          done,
        });
        return [
          ...(data.due_date ? [item(`due:${row.aspect.id}`, `${row.core.title} due`, data.due_date)] : []),
          ...(data.milestones ?? []).flatMap((m) =>
            m.due_date ? [item(`ms:${row.aspect.id}:${m.id}`, `${row.core.title}: ${m.label}`, m.due_date, m.done)] : [],
          ),
        ];
      }),
    move: async (id, start) => {
      const [kind, aspectId, milestoneId] = id.split(':');
      const date = start.toISOString();
      if (kind === 'due') {
        await updateAspect(aspectId!, { data: { due_date: date } });
        return;
      }
      const row = (await listByAspect('project')).find((r) => r.aspect.id === aspectId);
      const milestones = (row?.aspect.data as Partial<ProjectAspectData> | undefined)?.milestones ?? [];
      await updateAspect(aspectId!, {
        data: { milestones: milestones.map((m) => (m.id === milestoneId ? { ...m, due_date: date } : m)) },
      });
    },
  },
};
