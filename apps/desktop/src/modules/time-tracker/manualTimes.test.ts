import { describe, expect, it } from 'vitest';
import { manualTimes } from './manualTimes';

describe('manual time entry', () => {
  it('uses the next day when the end is before the start', () => {
    const t = manualTimes('2026-07-06', '23:00', '01:30');
    expect(t.nextDay).toBe(true);
    expect(t.seconds).toBe(2.5 * 3600);
  });
  it('stays on the day otherwise', () => {
    expect(manualTimes('2026-07-06', '09:00', '10:00')).toMatchObject({ nextDay: false, seconds: 3600 });
  });
});
