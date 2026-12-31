import { afterEach, describe, expect, it } from 'vitest';
import { Calendar, type EventInput } from '@fullcalendar/core';
import dayGridPlugin from '@fullcalendar/daygrid';
import rrulePlugin from '@fullcalendar/rrule';
import { CalendarEventAspectDataSchema } from '@syncrohws/shared-types';
import { readTimes, toEventTimes, toStored } from './eventData';

const at = (local: string) => new Date(local);

describe('what FullCalendar delivers can be saved (Berlin)', () => {
  const accepts = (times: unknown) => CalendarEventAspectDataSchema.parse(times);

  it('a selected day', () => {
    const times = toStored(at('2026-12-30T00:00'), at('2026-12-31T00:00'), true);
    expect(times).toEqual({ start: '2026-12-30', end: '2026-12-31', all_day: true });
    accepts(times);
  });

  it('a selected hour', () => {
    const times = toStored(at('2026-12-30T10:00'), at('2026-12-30T11:00'), false);
    expect(times).toEqual({
      start: '2026-12-30T09:00:00.000Z',
      end: '2026-12-30T10:00:00.000Z',
      all_day: false,
    });
    accepts(times);
  });

  it('a move and a resize', () => {
    accepts(toStored(at('2026-07-01T12:00'), at('2026-07-01T14:30'), false));
    expect(toStored(at('2026-07-01T12:00'), at('2026-07-01T14:30'), false).end).toBe(
      '2026-07-01T12:30:00.000Z',
    );
  });

  it('a move to "all day" and back, where FullCalendar has no end', () => {
    expect(toStored(at('2026-12-30T00:00'), null, true)).toMatchObject({ end: '2026-12-31' });
    const timed = toStored(at('2026-12-30T10:00'), null, false);
    expect(timed.end).toBe('2026-12-30T10:00:00.000Z');
    accepts(timed);
  });
});

describe('old all-day events with a time', () => {
  it('are read as local dates with an exclusive end', () => {
    // As the old editor stored "30th to 31st".
    expect(
      readTimes({ start: '2026-12-30T00:00:00.000Z', end: '2026-12-31T00:00:00.000Z', all_day: true }),
    ).toEqual({ start: '2026-12-30', end: '2027-01-01', all_day: true });
    // Local midnight as the end is already exclusive.
    expect(
      readTimes({ start: '2026-12-29T23:00:00.000Z', end: '2026-12-30T23:00:00.000Z', all_day: true }),
    ).toEqual({ start: '2026-12-30', end: '2026-12-31', all_day: true });
  });
});

describe('repeating events', () => {
  let calendar: Calendar;
  afterEach(() => calendar.destroy());

  function occurrences(event: EventInput, month: string): string[] {
    const el = document.body.appendChild(document.createElement('div'));
    calendar = new Calendar(el, {
      plugins: [dayGridPlugin, rrulePlugin],
      initialView: 'dayGridMonth',
      initialDate: month,
      events: [event],
    });
    calendar.render();
    return calendar.getEvents().map((e) => {
      const d = e.start!;
      return `${d.getMonth() + 1}-${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
    });
  }

  const weekly = (start: string) =>
    toEventTimes({
      start: at(start).toISOString(),
      end: new Date(at(start).getTime() + 3_600_000).toISOString(),
      all_day: false,
      recurrence_rule: 'FREQ=WEEKLY',
    });

  it('appear every Monday at 09:00 from 2 November on', () => {
    const found = occurrences(weekly('2026-11-02T09:00'), '2026-11-15');
    expect(found.slice(0, 5)).toEqual(['11-2 9:00', '11-9 9:00', '11-16 9:00', '11-23 9:00', '11-30 9:00']);
  });

  it('stay at 09:00 across the clock change in March', () => {
    const found = occurrences(weekly('2026-03-23T09:00'), '2026-03-15');
    expect(found.slice(0, 2)).toEqual(['3-23 9:00', '3-30 9:00']);
  });

  it('stay at 09:00 across the clock change in October', () => {
    const found = occurrences(weekly('2026-10-19T09:00'), '2026-10-15');
    expect(found).toEqual(expect.arrayContaining(['10-19 9:00', '10-26 9:00']));
  });

  it('work for all-day events with weekdays', () => {
    const found = occurrences(
      toEventTimes({
        start: '2026-11-02',
        end: '2026-11-03',
        all_day: true,
        recurrence_rule: 'RRULE:FREQ=WEEKLY;BYDAY=MO,WE;COUNT=3',
      }),
      '2026-11-15',
    );
    expect(found).toEqual(['11-2 0:00', '11-4 0:00', '11-9 0:00']);
  });

  it('shows an unreadable rule as a single event', () => {
    expect(toEventTimes({ start: '2026-11-02', end: '2026-11-03', all_day: true, recurrence_rule: 'nonsense' })).toEqual({
      start: '2026-11-02',
      end: '2026-11-03',
      allDay: true,
    });
  });
});
