/** The key under which a habit counts its completions: the day, or the Monday. */
import { addDays, localDateKey, parseDateKey, weekKey } from '@/lib/date';
import type { HabitAspectData } from '@syncrohws/shared-types';

export type Frequency = 'daily' | 'weekly';

export function periodKey(frequency: Frequency, date: Date = new Date()): string {
  return frequency === 'daily' ? localDateKey(date) : weekKey(date);
}

/**
 * Weekly habits once got daily keys from the editor, and UTC dates from the
 * view. Add each to its week. Returns null when every key is a Monday already.
 */
export function mergeIntoWeeks(completions: Record<string, number>): Record<string, number> | null {
  const merged: Record<string, number> = {};
  let changed = false;
  for (const [key, count] of Object.entries(completions)) {
    const week = /^\d{4}-\d{2}-\d{2}$/.test(key) ? weekKey(parseDateKey(key)) : key;
    changed ||= week !== key;
    merged[week] = (merged[week] ?? 0) + count;
  }
  return changed ? merged : null;
}

/** Is this day (weekly habit: week) marked as off? */
export function isOff(data: Partial<HabitAspectData>, date: Date = new Date()): boolean {
  const frequency = data.frequency ?? 'daily';
  if (frequency === 'daily' && data.days_off?.includes(date.getDay())) return true;
  return !!data.skipped?.includes(periodKey(frequency, date));
}

export const isDone = (data: Partial<HabitAspectData>, date: Date = new Date()): boolean =>
  (data.completions?.[periodKey(data.frequency ?? 'daily', date)] ?? 0) >= (data.target_count ?? 1);

/**
 * Periods in a row that were done. Days off neither count nor break it; the
 * running period counts once it is complete and does not break it before.
 */
export function streakOf(data: Partial<HabitAspectData>, now: Date = new Date()): number {
  const step = (data.frequency ?? 'daily') === 'daily' ? -1 : -7;
  let streak = isDone(data, now) ? 1 : 0;
  let date = addDays(now, step);
  // The limit also ends the walk when every day is off.
  for (let i = 0; i < 3000; i++, date = addDays(date, step)) {
    if (isDone(data, date)) streak++;
    else if (!isOff(data, date)) break;
  }
  return streak;
}

/** Share of the last `count` periods that were done, days off left out. 0–1. */
export function rateOf(data: Partial<HabitAspectData>, now: Date = new Date()): number {
  const [count, step] = (data.frequency ?? 'daily') === 'daily' ? [30, 1] : [4, 7];
  let done = 0;
  let counted = 0;
  for (let i = 0; i < count; i++) {
    const date = addDays(now, -i * step);
    if (isDone(data, date)) done++;
    else if (isOff(data, date)) continue;
    counted++;
  }
  return counted ? done / counted : 0;
}
