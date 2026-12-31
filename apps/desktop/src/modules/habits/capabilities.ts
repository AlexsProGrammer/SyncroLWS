import { t } from '@/i18n';
import type { CalendarItem, ToolCapabilities } from '@/registry/capabilities';
import { listByAspect, updateAspect, type AspectWithCore } from '@/core/entityStore';
import { periodKey } from '@/core/habitPeriod';
import { addDays, parseDateKey } from '@/lib/date';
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

  todayItems: async (day) =>
    (await active()).map((row) => {
      const data = dataOf(row);
      const target = data.target_count ?? 1;
      const count = data.completions?.[periodKey(data.frequency ?? 'daily', parseDateKey(day))] ?? 0;
      return {
        id: `habit-${row.core.id}`,
        section: t('Habits'),
        order: 30,
        title: row.core.title,
        subtitle: `${count}/${target}${data.frequency === 'weekly' ? ' this week' : ''}`,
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
        (await active()).map((row) => {
          const data = dataOf(row);
          const frequency = data.frequency ?? 'daily';
          const [count, step] = frequency === 'daily' ? [30, 1] : [4, 7];
          let done = 0;
          for (let i = 0; i < count; i++) {
            const key = periodKey(frequency, addDays(new Date(), -i * step));
            if ((data.completions?.[key] ?? 0) >= (data.target_count ?? 1)) done++;
          }
          return { x: row.core.title, y: Math.round((done / count) * 100) };
        }),
    },
  ],
};
