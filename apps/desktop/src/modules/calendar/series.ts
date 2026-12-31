/** Changing and deleting one occurrence of a repeating event, or the rest of it. */
import { createEntity, listByAspect, updateAspect } from '@/core/entityStore';
import { deleteWithUndo } from '@/core/trash';
import { addDaysToKey, localDateKey } from '@/lib/date';
import type { CalendarEventAspectData } from '@syncrohws/shared-types';
import type { SeriesScope } from '@/registry/capabilities';
import { readTimes, type EventTimes } from './eventData';
import { dayDiff, endBefore, restRule, shiftRule, startOf } from './repeat';

/** The whole series moved the way one of its occurrences was moved. */
export function movedSeries(series: EventTimes, occurrence: Date, next: EventTimes): EventTimes {
  const shift = dayDiff(localDateKey(occurrence), localDateKey(startOf(next)));
  const day = addDaysToKey(localDateKey(startOf(series)), shift);
  if (next.all_day) {
    return { start: day, end: addDaysToKey(day, dayDiff(next.start, next.end)), all_day: true };
  }
  const nextStart = new Date(next.start);
  const [y, m, d] = day.split('-').map(Number);
  const start = new Date(y!, m! - 1, d!, nextStart.getHours(), nextStart.getMinutes());
  const length = new Date(next.end).getTime() - nextStart.getTime();
  return { start: start.toISOString(), end: new Date(start.getTime() + length).toISOString(), all_day: false };
}

async function find(aspectId: string) {
  const row = (await listByAspect('calendar_event')).find((r) => r.aspect.id === aspectId);
  if (!row) throw new Error('This event no longer exists.');
  const data = row.aspect.data as CalendarEventAspectData;
  return { ...row, data, times: readTimes(data), rule: data.recurrence_rule ?? '' };
}

/** A new entry like the series, at other times. */
async function copy(
  row: Awaited<ReturnType<typeof find>>,
  data: Partial<CalendarEventAspectData>,
): Promise<string> {
  const { title, color, parent_id, description, description_json, tags } = row.core;
  const { core } = await createEntity({
    core: { title, color, parent_id, description, description_json, tags },
    aspects: [
      {
        aspect_type: 'calendar_event',
        data: { ...row.data, ...data },
        tool_instance_id: row.aspect.tool_instance_id,
      },
    ],
  });
  return core.id;
}

/**
 * `next` are the new times of the occurrence that started at `occurrence`.
 * Returns the id of the entry that now holds the changed occurrence.
 */
export async function changeOccurrence(
  aspectId: string,
  scope: SeriesScope,
  occurrence: Date,
  next: EventTimes,
): Promise<string> {
  const row = await find(aspectId);
  const { data, times, rule } = row;
  const day = localDateKey(occurrence);
  const exdates = data.exdates ?? [];
  if (scope === 'one') {
    const id = await copy(row, { ...next, recurrence_rule: null, exdates: [] });
    await updateAspect(aspectId, { data: { exdates: [...exdates, day] } });
    return id;
  }
  const shift = dayDiff(day, localDateKey(startOf(next)));
  if (scope === 'following' && day > localDateKey(startOf(times))) {
    const id = await copy(row, {
      ...next,
      recurrence_rule: shiftRule(restRule(rule, times, day), shift),
      exdates: exdates.filter((d) => d >= day).map((d) => addDaysToKey(d, shift)),
    });
    await updateAspect(aspectId, { data: { recurrence_rule: endBefore(rule, day) } });
    return id;
  }
  await updateAspect(aspectId, {
    data: {
      ...movedSeries(times, occurrence, next),
      recurrence_rule: shiftRule(rule, shift),
      exdates: exdates.map((d) => addDaysToKey(d, shift)),
    },
  });
  return row.core.id;
}

export async function removeOccurrence(aspectId: string, scope: SeriesScope, occurrence: Date): Promise<void> {
  const row = await find(aspectId);
  const day = localDateKey(occurrence);
  if (scope === 'one') {
    await updateAspect(aspectId, { data: { exdates: [...(row.data.exdates ?? []), day] } });
    return;
  }
  if (scope === 'following' && day > localDateKey(startOf(row.times))) {
    await updateAspect(aspectId, { data: { recurrence_rule: endBefore(row.rule, day) } });
    return;
  }
  await deleteWithUndo(row.core.id, 'event');
}

