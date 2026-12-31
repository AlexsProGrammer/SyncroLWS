import { afterEach, describe, expect, it, vi } from 'vitest';
import { addDaysToKey, localDateKey, startOfLocalDay, weekKey } from './date';
import { mergeIntoWeeks, periodKey } from '@/modules/habits/period';
import { getStreak, graphCells } from '@/modules/habits/HabitsView';

afterEach(() => vi.useRealTimers());

const at = (local: string) => vi.useFakeTimers({ now: new Date(local), toFake: ['Date'] });

describe('local dates (Berlin)', () => {
  it.each([
    ['January', '2026-01-07T00:30:00', '2026-01-07', '2026-01-05'],
    ['July', '2026-07-08T00:30:00', '2026-07-08', '2026-07-06'],
    ['a Sunday', '2026-07-12T00:30:00', '2026-07-12', '2026-07-06'],
    ['a Monday', '2026-07-13T00:30:00', '2026-07-13', '2026-07-13'],
  ])('at 00:30 in %s', (_, now, day, monday) => {
    at(now);
    expect(localDateKey()).toBe(day);
    expect(weekKey()).toBe(monday);
    expect(periodKey('daily')).toBe(day);
    expect(periodKey('weekly')).toBe(monday);
    expect(localDateKey(startOfLocalDay())).toBe(day);
  });

  it('adds days across the clock change', () => {
    expect(addDaysToKey('2026-03-28', 1)).toBe('2026-03-29');
    expect(addDaysToKey('2026-10-25', 1)).toBe('2026-10-26');
  });
});

describe('weekly habits', () => {
  it('adds daily keys to their week, once', () => {
    const merged = mergeIntoWeeks({ '2026-07-06': 1, '2026-07-08': 2, '2026-07-12': 1, '2026-07-13': 1 });
    expect(merged).toEqual({ '2026-07-06': 4, '2026-07-13': 1 });
    expect(mergeIntoWeeks(merged!)).toBeNull();
  });

  it('counts a streak and draws one cell per week', () => {
    at('2026-07-12T00:30:00');
    expect(getStreak({ '2026-07-06': 1, '2026-06-29': 1 }, 1, 'weekly')).toBe(2);
    const cells = graphCells('weekly');
    expect(cells).toHaveLength(13);
    expect(cells.at(-1)!.key).toBe('2026-07-06');
    expect(graphCells('daily').at(-1)!.key).toBe('2026-07-12');
  });
});
