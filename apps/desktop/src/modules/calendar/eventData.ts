/**
 * Between stored calendar data and FullCalendar.
 *
 * Timed events store UTC timestamps. All-day events store plain dates with an
 * exclusive end; older ones with a time are read as their local date.
 */
import type { EventInput } from '@fullcalendar/core';
import { rrulestr } from 'rrule';
import type { CalendarEventAspectData } from '@syncrohws/shared-types';
import { addDaysToKey, localDateKey, parseDateKey } from '@/lib/date';

export interface EventTimes {
  start: string;
  end: string;
  all_day: boolean;
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** What FullCalendar delivers after a selection, drop or resize. */
export function toStored(start: Date, end: Date | null, allDay: boolean): EventTimes {
  if (allDay) {
    const first = localDateKey(start);
    const last = end ? localDateKey(end) : first;
    return { start: first, end: last > first ? last : addDaysToKey(first, 1), all_day: true };
  }
  const until = end && end > start ? end : new Date(start.getTime() + 3_600_000);
  return { start: start.toISOString(), end: until.toISOString(), all_day: false };
}

/** Stored times in today's format, without writing anything. */
export function readTimes(data: Partial<CalendarEventAspectData>): EventTimes {
  const start = data.start ?? new Date().toISOString();
  const end = data.end ?? start;
  if (!data.all_day) return { start, end, all_day: false };
  const first = DATE_ONLY.test(start) ? start : localDateKey(new Date(start));
  let last: string;
  if (DATE_ONLY.test(end)) last = end;
  else {
    const d = new Date(end);
    // The old editor saved the last day itself; a midnight end is already exclusive.
    last = localDateKey(d);
    if (d.getHours() !== 0 || d.getMinutes() !== 0) last = addDaysToKey(last, 1);
  }
  return { start: first, end: last > first ? last : addDaysToKey(first, 1), all_day: true };
}

/** `YYYY-MM-DDTHH:mm:ss` without a zone: FullCalendar keeps this wall-clock time. */
function wallClock(iso: string): string {
  const d = new Date(iso);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${localDateKey(d)}T${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}

/**
 * The saved rule with the event start as `DTSTART`. Without it the series has
 * no time of day. Returns null for a rule that cannot be read.
 */
export function recurrence(rule: string, times: EventTimes): EventInput['rrule'] | null {
  try {
    const parsed = rrulestr(rule.trim().replace(/^RRULE:/i, ''));
    const options = { ...('origOptions' in parsed ? parsed.origOptions : {}) } as Record<string, unknown>;
    if (options['freq'] === undefined) return null;
    delete options['tzid'];
    const until = options['until'] as Date | null | undefined;
    // `UNTIL=…Z` is a moment; FullCalendar expects the local wall clock as UTC.
    if (until) options['until'] = new Date(until.getTime() - until.getTimezoneOffset() * 60_000);
    options['dtstart'] = times.all_day ? times.start : wallClock(times.start);
    return options as EventInput['rrule'];
  } catch {
    return null;
  }
}

/** The time part of a FullCalendar event input. */
export function toEventTimes(data: Partial<CalendarEventAspectData>): EventInput {
  const times = readTimes(data);
  const base: EventInput = { start: times.start, end: times.end, allDay: times.all_day };
  if (!data.recurrence_rule) return base;
  const rrule = recurrence(data.recurrence_rule, times);
  if (!rrule) return base;
  // Skipped dates, written like the start of the series.
  const time = times.all_day ? '' : wallClock(times.start).slice(10);
  const exdate = (data.exdates ?? []).map((day) => `${day}${time}`);
  const length = times.all_day
    ? {
        days: Math.round(
          (parseDateKey(times.end).getTime() - parseDateKey(times.start).getTime()) / 86_400_000,
        ),
      }
    : {
        milliseconds:
          Math.max(0, new Date(times.end).getTime() - new Date(times.start).getTime()) || 3_600_000,
      };
  return { allDay: times.all_day, rrule, duration: length, ...(exdate.length ? { exdate } : {}) };
}
