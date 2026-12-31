import { t } from '@/i18n';
import type { ToolCapabilities } from '@/registry/capabilities';
import { listByAspect } from '@/core/entityStore';
import { loadTree, projectIn } from '@/core/projects';
import { useTimerStore } from '@/store/timerStore';
import { formatDuration, formatHours } from '@/lib/duration';
import { startOfLocalDay, parseDateKey, addDays } from '@/lib/date';
import type { TimeLogAspectData } from '@syncrohws/shared-types';

const dataOf = (data: Record<string, unknown>) => data as Partial<TimeLogAspectData>;

export const capabilities: ToolCapabilities = {
  quickCreate: {
    get label() { return t('Time entry'); },
    aspectType: 'time_log',
    // A new time entry is a timer that starts now.
    create: async (text, ctx) =>
      (await useTimerStore.getState().start({ title: text, projectId: ctx.projectId, toolInstanceId: ctx.toolInstanceId }))
        .entity_id,
  },

  calendarSource: {
    id: 'time-logs',
    get label() { return t('Time logs'); },
    color: '#22c55e',
    list: async (from, to) =>
      (await listByAspect('time_log', { from: addDays(from, -1).toISOString(), to: to.toISOString() })).flatMap(
        (row) => {
          const { start, end } = dataOf(row.aspect.data);
          if (!start || !end) return [];
          return [
            {
              id: row.aspect.id,
              entityId: row.core.id,
              aspectType: 'time_log' as const,
              title: row.core.title || t('Time log'),
              start,
              end,
              allDay: false,
              color: '#16a34a',
            },
          ];
        },
      ),
  },

  todayItems: async (day) => {
    const from = startOfLocalDay(parseDateKey(day));
    const logs = await listByAspect('time_log', {
      from: from.toISOString(),
      to: addDays(from, 1).toISOString(),
    });
    const seconds = logs.reduce((sum, r) => sum + (dataOf(r.aspect.data).duration_seconds ?? 0), 0);
    const running = useTimerStore.getState().running;
    return [
      ...(running
        ? [
            {
              id: 'timer',
              section: t('Running timer'),
              order: 0,
              title: running.title || t('Time log'),
              subtitle: formatDuration(Math.floor((Date.now() - new Date(running.start).getTime()) / 1000)),
              entityId: running.entityId,
              aspectType: 'time_log' as const,
            },
          ]
        : []),
      { id: 'hours', section: t('Hours today'), order: 40, title: formatHours(seconds) },
    ];
  },

  metrics: [
    {
      id: 'hours-per-project',
      get label() { return t('Hours per project'); },
      get unit() { return t('Hours'); },
      list: async () => {
        const tree = await loadTree();
        const names = new Map(
          (await listByAspect('project')).map((r) => [r.core.id, r.core.title || t('Untitled Project')]),
        );
        const totals = new Map<string, number>();
        for (const row of await listByAspect('time_log')) {
          const data = dataOf(row.aspect.data);
          const project = projectIn(tree, row.core.id);
          // Logs that are not linked yet keep their text.
          const name = (project && names.get(project)) || data.project || t('No project');
          totals.set(name, (totals.get(name) ?? 0) + (data.duration_seconds ?? 0));
        }
        return [...totals]
          .map(([x, seconds]) => ({ x, y: Math.round((seconds / 3600) * 100) / 100 }))
          .sort((a, b) => b.y - a.y);
      },
    },
  ],
};
