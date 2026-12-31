import { t } from '@/i18n';
import { RRule, rrulestr } from 'rrule';
import type { ToolCapabilities } from '@/registry/capabilities';
import { createEntity, listByAspect, updateAspect } from '@/core/entityStore';
import { resolveToolInstance } from '@/core/toolInstances';
import { startTimerAction } from '@/core/timerAction';
import { addDays, parseDateKey } from '@/lib/date';
import { readTimes, toEventTimes, toStored, type EventTimes } from './eventData';
import type { CalendarEventAspectData } from '@syncrohws/shared-types';

/** Does the event (or one of its repeats) touch the day? */
function onDay(data: Partial<CalendarEventAspectData>, day: string): EventTimes | null {
  const times = readTimes(data);
  const from = parseDateKey(day);
  const to = addDays(from, 1);
  const start = times.all_day ? parseDateKey(times.start) : new Date(times.start);
  const end = times.all_day ? parseDateKey(times.end) : new Date(times.end);
  if (!data.recurrence_rule) return start < to && (end > from || start >= from) ? times : null;
  try {
    // rrule computes in "UTC wall clock": give it the local time as if it were UTC.
    const wall = (d: Date) =>
      new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()));
    const rule = new RRule({
      ...rrulestr(data.recurrence_rule.trim().replace(/^RRULE:/i, '')).origOptions,
      dtstart: wall(start),
    });
    return rule.between(wall(from), new Date(wall(to).getTime() - 1), true).length > 0 ? times : null;
  } catch {
    return null;
  }
}

const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });

export const capabilities: ToolCapabilities = {
  quickCreate: {
    get label() { return t('Event'); },
    aspectType: 'calendar_event',
    create: async (text, ctx) => {
      const tool_instance_id = await resolveToolInstance('calendar', ctx.toolInstanceId);
      const start = new Date();
      start.setMinutes(60, 0, 0);
      const { core } = await createEntity({
        core: { title: text, color: '#3b82f6', parent_id: ctx.projectId ?? null },
        aspects: [{ aspect_type: 'calendar_event', data: { ...toStored(start, null, false) }, tool_instance_id }],
      });
      return core.id;
    },
  },

  actions: [startTimerAction('calendar_event')],

  calendarSource: {
    id: 'events',
    get label() { return t('Events'); },
    color: '#3b82f6',
    defaultOn: true,
    // Time blocks of tasks are shown by the tasks.
    list: async (_from, _to, ctx) => {
      const tasks = new Set((await listByAspect('task')).map((r) => r.core.id));
      const rows = await listByAspect('calendar_event', {
        tool_instance_id: ctx?.toolInstanceId ?? undefined,
      });
      return rows
        .filter((r) => !tasks.has(r.core.id))
        .map((r) => {
          const data = r.aspect.data as Partial<CalendarEventAspectData>;
          const times = readTimes(data);
          const input = toEventTimes(data);
          return {
            id: r.aspect.id,
            entityId: r.core.id,
            aspectType: 'calendar_event' as const,
            title: r.core.title,
            start: times.start,
            end: times.end,
            allDay: times.all_day,
            color: r.core.color,
            movable: !input.rrule,
            extra: input as Record<string, unknown>,
          };
        });
    },
    move: async (aspectId, start, end, allDay) => {
      await updateAspect(aspectId, { data: { ...toStored(start, end, allDay) } });
    },
  },

  todayItems: async (day) =>
    (await listByAspect('calendar_event')).flatMap((row) => {
      const times = onDay(row.aspect.data as Partial<CalendarEventAspectData>, day);
      if (!times) return [];
      return [
        {
          id: `event-${row.aspect.id}`,
          section: t('Events'),
          order: times.all_day ? 10 : 11,
          title: row.core.title || 'Untitled event',
          subtitle: times.all_day ? 'All day' : `${clock(times.start)} – ${clock(times.end)}`,
          entityId: row.core.id,
          aspectType: 'calendar_event' as const,
        },
      ];
    }),
};
