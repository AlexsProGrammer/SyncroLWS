import { beforeEach, describe, expect, it } from 'vitest';
import { listByAspect, createEntity } from '@/core/entityStore';
import { dueReminders } from '@/core/reminders';
import { getCurrentWorkspaceId, loadProfileDB, loadWorkspaceDB, openWorkspaceDB } from '@/core/db';
import { capabilities } from './capabilities';
import { toEventTimes } from './eventData';
import { buildRule, endBefore, parseRepeat, restRule, shiftRule } from './repeat';
import { changeOccurrence, removeOccurrence } from './series';

const iso = (local: string) => new Date(local).toISOString();

describe('the rules the editor offers', () => {
  it('writes and reads them', () => {
    const repeat = { freq: 'weekly' as const, days: [1, 3], until: '2027-03-31' };
    expect(parseRepeat(buildRule(repeat))).toEqual(repeat);
    expect(parseRepeat('FREQ=DAILY')).toEqual({ freq: 'daily', days: [], until: null });
    expect(parseRepeat('FREQ=DAILY;INTERVAL=3')).toBeNull();
  });

  it('cuts, shifts and continues a series', () => {
    expect(parseRepeat(endBefore('FREQ=DAILY;COUNT=9', '2026-11-10'))?.until).toBe('2026-11-09');
    expect(shiftRule('FREQ=WEEKLY;BYDAY=SU', 1)).toBe('FREQ=WEEKLY;BYDAY=MO');
    const times = { start: '2026-11-02', end: '2026-11-03', all_day: true };
    expect(restRule('FREQ=DAILY;COUNT=10', times, '2026-11-05')).toBe('FREQ=DAILY;COUNT=7');
  });

  it('leaves skipped dates out for the calendar', () => {
    const input = toEventTimes({
      start: iso('2026-11-02T09:00'),
      end: iso('2026-11-02T10:00'),
      all_day: false,
      recurrence_rule: 'FREQ=WEEKLY',
      exdates: ['2026-11-09'],
    });
    expect(input['exdate']).toEqual(['2026-11-09T09:00:00']);
  });
});

// Set up like the other tests that use the database.
describe('occurrences of a series', () => {
  let aspectId: string;
  const rows = async () =>
    (await listByAspect('calendar_event', { orderBy: { field: 'start' } })).map((r) => r.aspect.data);

  beforeEach(async () => {
    await loadProfileDB(crypto.randomUUID());
    await loadWorkspaceDB(crypto.randomUUID());
    const { aspects } = await createEntity({
      core: { title: 'Sport' },
      aspects: [
        {
          aspect_type: 'calendar_event',
          data: {
            start: iso('2026-11-02T09:00'),
            end: iso('2026-11-02T10:00'),
            all_day: false,
            recurrence_rule: 'FREQ=WEEKLY;BYDAY=MO',
            reminder_minutes: 10,
          },
        },
      ],
    });
    aspectId = aspects[0]!.id;
  });

  const second = new Date('2026-11-09T09:00');
  const moved = {
    start: iso('2026-11-10T11:00'),
    end: iso('2026-11-10T12:00'),
    all_day: false,
  };

  it('moves only one', async () => {
    await changeOccurrence(aspectId, 'one', second, moved);
    const [series, single] = await rows();
    expect(series).toMatchObject({ exdates: ['2026-11-09'] });
    expect(single).toMatchObject({ start: moved.start, recurrence_rule: null });
  });

  it('moves this and the following ones', async () => {
    await changeOccurrence(aspectId, 'following', second, moved);
    const [series, rest] = await rows();
    expect(parseRepeat(series!['recurrence_rule'] as string)?.until).toBe('2026-11-08');
    expect(rest).toMatchObject({ start: moved.start, recurrence_rule: 'FREQ=WEEKLY;BYDAY=TU' });
  });

  it('moves all', async () => {
    await changeOccurrence(aspectId, 'all', second, moved);
    const [series] = await rows();
    expect(series).toMatchObject({ start: iso('2026-11-03T11:00'), recurrence_rule: 'FREQ=WEEKLY;BYDAY=TU' });
  });

  it('deletes one or the rest', async () => {
    await removeOccurrence(aspectId, 'one', second);
    await removeOccurrence(aspectId, 'following', new Date('2026-11-23T09:00'));
    const [series] = await rows();
    expect(series).toMatchObject({ exdates: ['2026-11-09'] });
    expect(parseRepeat(series!['recurrence_rule'] as string)?.until).toBe('2026-11-22');
  });

  it('reminds before each occurrence', async () => {
    const ws = await openWorkspaceDB(getCurrentWorkspaceId()!);
    const found = await capabilities.reminders!(new Date('2026-11-16T08:45'), new Date('2026-11-16T08:55'), ws);
    expect(found).toHaveLength(1);
    expect(new Date(found[0]!.at)).toEqual(new Date('2026-11-16T08:50'));
    expect(dueReminders(found, {}, found[0]!.at)).toHaveLength(1);
    expect(dueReminders(found, { [found[0]!.key]: 1 }, found[0]!.at)).toHaveLength(0);
  });
});
