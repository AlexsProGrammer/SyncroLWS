/** The key under which a habit counts its completions: the day, or the Monday. */
import { localDateKey, parseDateKey, weekKey } from '@/lib/date';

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
