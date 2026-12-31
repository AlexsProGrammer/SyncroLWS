/** The example of `docs/tool-interface.md`: everything a tool can offer. */
import { t } from '@/i18n';
import { Check } from 'lucide-react';
import type { CalendarItem, ToolCapabilities } from '@/registry/capabilities';
import { createEntity, listByAspect, updateAspect, type AspectWithCore } from '@/core/entityStore';
import { resolveToolInstance } from '@/core/toolInstances';
import { startTimerAction } from '@/core/timerAction';
import { isTaskDone, nextOrder, setTaskDone } from '@/core/tasks';
import { localDateKey, addDaysToKey, weekKey } from '@/lib/date';
import type { TaskAspectData } from '@syncrohws/shared-types';

const dataOf = (row: AspectWithCore) => row.aspect.data as Partial<TaskAspectData>;

const toggle = (row: AspectWithCore) => () => setTaskDone(row.aspect, !isTaskDone(row.aspect.data));

export const capabilities: ToolCapabilities = {
  quickCreate: {
    get label() { return t('Task'); },
    aspectType: 'task',
    create: async (text, ctx) => {
      const tool_instance_id = await resolveToolInstance('tasks', ctx.toolInstanceId);
      const { core } = await createEntity({
        core: { title: text, parent_id: ctx.projectId ?? null },
        aspects: [{ aspect_type: 'task', data: { column_id: 'todo' }, tool_instance_id, sort_order: await nextOrder(tool_instance_id) }],
      });
      return core.id;
    },
  },

  actions: [
    startTimerAction('task'),
    {
      id: 'toggle-done',
      get label() { return t('Mark done / reopen'); },
      icon: Check,
      appliesTo: (entity) => entity.aspects.some((a) => a.aspect_type === 'task'),
      run: async (entity) => {
        const aspect = entity.aspects.find((a) => a.aspect_type === 'task')!;
        await setTaskDone(aspect, !isTaskDone(aspect.data));
      },
    },
  ],

  calendarSource: {
    id: 'tasks',
    get label() { return t('Tasks'); },
    color: '#6366f1',
    defaultOn: true,
    // A task with a time block shows at its block, otherwise on its due date.
    list: async () => {
      const blocks = new Map(
        (await listByAspect('calendar_event')).map((r) => [r.core.id, r.aspect.data]),
      );
      return (await listByAspect('task')).flatMap((row): CalendarItem[] => {
        const block = blocks.get(row.core.id) as { start: string; end: string; all_day?: boolean } | undefined;
        const due = dataOf(row).due_date;
        if (!block && !due) return [];
        const done = isTaskDone(row.aspect.data);
        return [
          {
            id: row.core.id,
            entityId: row.core.id,
            aspectType: 'task',
            title: row.core.title,
            start: block ? block.start : localDateKey(new Date(due!)),
            end: block?.end,
            allDay: block ? !!block.all_day : true,
            movable: true,
            done,
            toggle: toggle(row),
          },
        ];
      });
    },
    move: async (id, start, end, allDay) => {
      const block = (await listByAspect('calendar_event')).find((r) => r.core.id === id);
      if (block) {
        const until = end ?? new Date(start.getTime() + 3_600_000);
        await updateAspect(block.aspect.id, {
          data: allDay
            ? {
                start: localDateKey(start),
                end: end ? localDateKey(end) : addDaysToKey(localDateKey(start), 1),
                all_day: true,
              }
            : { start: start.toISOString(), end: until.toISOString(), all_day: false },
        });
        return;
      }
      const task = (await listByAspect('task')).find((r) => r.core.id === id);
      if (task) await updateAspect(task.aspect.id, { data: { due_date: start.toISOString() } });
    },
  },

  todayItems: async (day) =>
    (await listByAspect('task')).flatMap((row) => {
      const due = dataOf(row).due_date;
      if (!due || isTaskDone(row.aspect.data)) return [];
      const dueDay = localDateKey(new Date(due));
      if (dueDay > day) return [];
      return [
        {
          id: `task-${row.core.id}`,
          section: dueDay < day ? t('Overdue tasks') : t('Due today'),
          order: dueDay < day ? 20 : 21,
          title: row.core.title || t('Untitled task'),
          subtitle: dueDay < day ? t('due {{day}}', { day: dueDay }) : undefined,
          entityId: row.core.id,
          aspectType: 'task' as const,
          done: false,
          toggle: toggle(row),
        },
      ];
    }),

  metrics: [
    {
      id: 'finished-tasks',
      get label() { return t('Finished tasks per week'); },
      get unit() { return t('Tasks'); },
      // By the last change of the task: when it was ticked off.
      list: async () => {
        const weeks = new Map<string, number>();
        for (const row of await listByAspect('task')) {
          if (!isTaskDone(row.aspect.data)) continue;
          const week = weekKey(new Date(row.aspect.updated_at));
          weeks.set(week, (weeks.get(week) ?? 0) + 1);
        }
        return [...weeks].sort().map(([x, y]) => ({ x, y }));
      },
    },
  ],
};
