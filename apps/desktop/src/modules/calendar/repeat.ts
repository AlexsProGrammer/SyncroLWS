/** Repetition rules (RRULE): what the editor offers, and splitting a series. */
import { RRule, rrulestr } from 'rrule';
import { addDaysToKey, localDateKey, parseDateKey } from '@/lib/date';
import type { EventTimes } from './eventData';

export type Freq = 'daily' | 'weekly' | 'monthly';

export interface Repeat {
  freq: Freq;
  /** Weekly only. 0 = Sunday. */
  days: number[];
  /** Last day, `YYYY-MM-DD`. */
  until: string | null;
}

/** Index is the weekday of `Date.getDay()`. */
const CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

function parts(rule: string): Map<string, string> {
  return new Map(
    rule
      .trim()
      .replace(/^RRULE:/i, '')
      .split(';')
      .filter(Boolean)
      .map((p) => {
        const [key = '', value = ''] = p.split('=');
        return [key.toUpperCase(), value.toUpperCase()];
      }),
  );
}

const join = (map: Map<string, string>): string => [...map].map(([k, v]) => `${k}=${v}`).join(';');

/** `UNTIL` as a moment: the end of that day here. */
const untilValue = (day: string): string =>
  new Date(`${day}T23:59:59`).toISOString().replace(/[-:]|\.\d{3}/g, '');

function untilDay(value: string): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(value);
  if (!m) return null;
  if (!m[7]) return `${m[1]}-${m[2]}-${m[3]}`;
  return localDateKey(new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`));
}

/** Null for a rule the editor cannot show without losing something. */
export function parseRepeat(rule: string): Repeat | null {
  const map = parts(rule);
  const freq = map.get('FREQ')?.toLowerCase();
  if (freq !== 'daily' && freq !== 'weekly' && freq !== 'monthly') return null;
  for (const key of map.keys()) {
    if (!['FREQ', 'UNTIL', 'WKST', 'BYDAY'].includes(key)) return null;
  }
  const codes = map.get('BYDAY')?.split(',') ?? [];
  if (codes.length && (freq !== 'weekly' || codes.some((c) => !CODES.includes(c)))) return null;
  const until = map.get('UNTIL');
  return { freq, days: codes.map((c) => CODES.indexOf(c)), until: until ? untilDay(until) : null };
}

export function buildRule(repeat: Repeat): string {
  const map = new Map([['FREQ', repeat.freq.toUpperCase()]]);
  if (repeat.freq === 'weekly' && repeat.days.length) map.set('BYDAY', repeat.days.map((d) => CODES[d]!).join(','));
  if (repeat.until) map.set('UNTIL', untilValue(repeat.until));
  return join(map);
}

/** rrule computes in "UTC wall clock": the local time as if it were UTC. */
export const asWall = (d: Date): Date =>
  new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()));

export const startOf = (times: EventTimes): Date => (times.all_day ? parseDateKey(times.start) : new Date(times.start));

/** The rule in wall-clock time, or null if it cannot be read. */
export function ruleFor(rule: string, times: EventTimes): RRule | null {
  try {
    const options = { ...rrulestr(rule.trim().replace(/^RRULE:/i, '')).origOptions };
    delete options.tzid;
    if (options.freq === undefined) return null;
    if (options.until) options.until = asWall(options.until);
    return new RRule({ ...options, dtstart: asWall(startOf(times)) });
  } catch {
    return null;
  }
}

/** The series stops before this day. */
export function endBefore(rule: string, day: string): string {
  const map = parts(rule);
  map.delete('COUNT');
  map.set('UNTIL', untilValue(addDaysToKey(day, -1)));
  return join(map);
}

export const dayDiff = (from: string, to: string): number =>
  Math.round((parseDateKey(to).getTime() - parseDateKey(from).getTime()) / 86_400_000);

/** The rule moved by some days (weekdays and end date go along). */
export function shiftRule(rule: string, days: number): string {
  if (!days) return rule;
  const map = parts(rule);
  const byday = map.get('BYDAY');
  if (byday) {
    map.set(
      'BYDAY',
      byday
        .split(',')
        .map((c) => (CODES.includes(c) ? CODES[(((CODES.indexOf(c) + days) % 7) + 7) % 7]! : c))
        .join(','),
    );
  }
  map.delete('BYMONTHDAY');
  const until = map.get('UNTIL');
  const day = until ? untilDay(until) : null;
  if (day) map.set('UNTIL', untilValue(addDaysToKey(day, days)));
  return join(map);
}

/** The rule of the part of a series that starts on `day`. */
export function restRule(rule: string, times: EventTimes, day: string): string {
  const map = parts(rule);
  const count = Number(map.get('COUNT'));
  if (!count) return rule;
  const before = ruleFor(rule, times)?.between(
    asWall(startOf(times)),
    new Date(asWall(parseDateKey(day)).getTime() - 1),
    true,
  ).length;
  map.set('COUNT', String(Math.max(1, count - (before ?? 0))));
  return join(map);
}
