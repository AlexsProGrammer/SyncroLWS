import { formatDate, formatTime } from '@/i18n/format';
import { t } from '@/i18n';
import type { Reminder, ToolCapabilities } from '@/registry/capabilities';
import type { WorkspaceHandle } from '@/core/db';
import { createEntity, listByAspect, updateAspect } from '@/core/entityStore';
import { resolveToolInstance } from '@/core/toolInstances';
import { startTimerAction } from '@/core/timerAction';
import { addDays, localDateKey, parseDateKey } from '@/lib/date';
import { asWall, ruleFor, startOf } from './repeat';
import { changeOccurrence, removeOccurrence } from './series';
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
  if ((data.exdates ?? []).includes(day)) return null;
  const rule = ruleFor(data.recurrence_rule, times);
  return rule?.between(asWall(from), new Date(asWall(to).getTime() - 1), true).length ? times : null;
}

/** Reminders of the events (and time blocks) that start soon after `from`. */
async function reminders(from: Date, to: Date, ws: WorkspaceHandle): Promise<Reminder[]> {
  const found: Reminder[] = [];
  for (const { core, aspect } of await listByAspect('calendar_event', { ws })) {
    const data = aspect.data as Partial<CalendarEventAspectData>;
    const before = data.reminder_minutes;
    if (before === null || before === undefined) continue;
    const times = readTimes(data);
    // All-day events count as starting at 09:00.
    const first = startOf(times);
    if (times.all_day) first.setHours(9);
    const lead = before * 60_000;
    let starts = [first];
    if (data.recurrence_rule) {
      const rule = ruleFor(data.recurrence_rule, times);
      starts = (
        rule?.between(
          asWall(addDays(new Date(from.getTime() + lead), -1)),
          asWall(addDays(new Date(to.getTime() + lead), 1)),
          true,
        ) ?? []
      ).flatMap((wall) => {
        const start = new Date(
          wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate(),
          times.all_day ? 9 : wall.getUTCHours(), wall.getUTCMinutes(),
        );
        return (data.exdates ?? []).includes(localDateKey(start)) ? [] : [start];
      });
    }
    for (const start of starts) {
      const at = start.getTime() - lead;
      if (at <= from.getTime() || at > to.getTime()) continue;
      found.push({
        key: `event:${aspect.id}:${start.toISOString()}:${before}`,
        at,
        title: core.title || t('Untitled event'),
        body: times.all_day ? formatDate(start) : `${formatDate(start)}, ${formatTime(start.toISOString())}`,
      });
    }
  }
  return found;
}

const clock = (iso: string) =>
  formatTime(iso);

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
            movable: true,
            series: input.rrule
              ? {
                  change: (scope, occurrence, start, end, allDay) =>
                    changeOccurrence(r.aspect.id, scope, occurrence, toStored(start, end, allDay)),
                  remove: (scope, occurrence) => removeOccurrence(r.aspect.id, scope, occurrence),
                }
              : undefined,
            extra: input as Record<string, unknown>,
          };
        });
    },
    move: async (aspectId, start, end, allDay) => {
      await updateAspect(aspectId, { data: { ...toStored(start, end, allDay) } });
    },
  },

  reminders,

  todayItems: async (day) =>
    (await listByAspect('calendar_event')).flatMap((row) => {
      const times = onDay(row.aspect.data as Partial<CalendarEventAspectData>, day);
      if (!times) return [];
      return [
        {
          id: `event-${row.aspect.id}`,
          section: t('Events'),
          order: times.all_day ? 10 : 11,
          title: row.core.title || t('Untitled event'),
          subtitle: times.all_day ? t('All day') : `${clock(times.start)} – ${clock(times.end)}`,
          entityId: row.core.id,
          aspectType: 'calendar_event' as const,
        },
      ];
    }),
};
