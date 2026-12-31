import { t } from '@/i18n';
import type { CalendarItem, Reminder, ToolCapabilities } from '@/registry/capabilities';
import { listByAspect, updateAspect, type AspectWithCore } from '@/core/entityStore';
import { isDone, isOff, periodKey, rateOf } from '@/core/habitPeriod';
import { localDateKey, parseDateKey } from '@/lib/date';
import type { HabitAspectData } from '@syncrohws/shared-types';

const dataOf = (row: AspectWithCore) => row.aspect.data as Partial<HabitAspectData>;

const active = async () => (await listByAspect('habit')).filter((r) => !dataOf(r).archived);

/** One click counts one; a complete period is cleared again. */
async function tick(row: AspectWithCore, date: Date): Promise<void> {
  const data = dataOf(row);
  const key = periodKey(data.frequency ?? 'daily', date);
  const completions = { ...(data.completions ?? {}) };
  const current = completions[key] ?? 0;
  if (current >= (data.target_count ?? 1)) delete completions[key];
  else completions[key] = current + 1;
  await updateAspect(row.aspect.id, { data: { completions } });
}

export const capabilities: ToolCapabilities = {
  calendarSource: {
    id: 'habits',
    get label() { return t('Habits'); },
    color: '#14b8a6',
    list: async () =>
      (await active()).flatMap((row) =>
        Object.entries(dataOf(row).completions ?? {}).map(
          ([key, count]): CalendarItem => ({
            id: `${row.aspect.id}:${key}`,
            entityId: row.core.id,
            aspectType: 'habit',
            title: row.core.title,
            start: key,
            allDay: true,
            color: row.core.color,
            done: count >= (dataOf(row).target_count ?? 1),
          }),
        ),
      ),
  },

  reminders: async (from, to, ws) => {
    const found: Reminder[] = [];
    for (const row of await listByAspect('habit', { ws })) {
      const data = dataOf(row);
      const [hour, minute] = (data.reminder_time ?? '').split(':').map(Number);
      if (data.archived || hour === undefined || minute === undefined) continue;
      // The window can reach over midnight.
      for (const day of new Set([localDateKey(from), localDateKey(to)])) {
        const at = parseDateKey(day);
        at.setHours(hour, minute);
        if (at <= from || at > to || isOff(data, at) || isDone(data, at)) continue;
        found.push({
          key: `habit:${row.aspect.id}:${day}:${data.reminder_time}`,
          at: at.getTime(),
          title: row.core.title,
          body: t('Time for your habit'),
        });
      }
    }
    return found;
  },

  todayItems: async (day) =>
    (await active()).filter((row) => !isOff(dataOf(row), parseDateKey(day)) || isDone(dataOf(row), parseDateKey(day))).map((row) => {
      const data = dataOf(row);
      const target = data.target_count ?? 1;
      const count = data.completions?.[periodKey(data.frequency ?? 'daily', parseDateKey(day))] ?? 0;
      return {
        id: `habit-${row.core.id}`,
        section: t('Habits'),
        order: 30,
        title: row.core.title,
        subtitle: `${count}/${target}${data.frequency === 'weekly' ? ` ${t('this week')}` : ''}`,
        entityId: row.core.id,
        aspectType: 'habit' as const,
        done: count >= target,
        toggle: () => tick(row, parseDateKey(day)),
      };
    }),

  metrics: [
    {
      id: 'habit-rate',
      get label() { return t('Habit rate, last 30 days'); },
      get unit() { return t('%'); },
      list: async () =>
        (await active()).map((row) => ({ x: row.core.title, y: Math.round(rateOf(dataOf(row)) * 100) })),
    },
  ],
};
