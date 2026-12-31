import { describe, expect, it } from 'vitest';
import { rateOf, streakOf } from './habitPeriod';

// A Monday.
const monday = new Date('2026-11-09T12:00');

describe('days off', () => {
  const data = { completions: { '2026-11-09': 1, '2026-11-06': 1, '2026-11-05': 1 } };

  it('break a streak unless they are off', () => {
    expect(streakOf(data, monday)).toBe(1);
    expect(streakOf({ ...data, days_off: [0, 6] }, monday)).toBe(3);
    expect(streakOf({ ...data, skipped: ['2026-11-08', '2026-11-07'] }, monday)).toBe(3);
  });

  it('are left out of the rate', () => {
    expect(rateOf({ ...data, days_off: [0, 6] }, monday)).toBeGreaterThan(rateOf(data, monday));
    expect(streakOf({ completions: {}, days_off: [0, 1, 2, 3, 4, 5, 6] }, monday)).toBe(0);
  });

  it('work for weekly habits with several times a week', () => {
    const weekly = { frequency: 'weekly' as const, target_count: 3, completions: { '2026-10-26': 3, '2026-11-09': 1 } };
    expect(streakOf(weekly, monday)).toBe(0);
    expect(streakOf({ ...weekly, skipped: ['2026-11-02'] }, monday)).toBe(1);
  });
});
