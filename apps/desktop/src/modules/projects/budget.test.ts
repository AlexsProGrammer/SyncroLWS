import { describe, expect, it } from 'vitest';
import { budgetUse } from './budget';

const log = (hours: number, rateCents = 0) => ({ entityId: 'e', aspectId: 'a', title: '', start: '', seconds: hours * 3600, rateCents });

describe('budget', () => {
  it('warns from 80 %', () => {
    expect(budgetUse({ budget_hours: 10 }, [log(7.9)])[0]!.warn).toBe(false);
    expect(budgetUse({ budget_hours: 10 }, [log(8)])[0]!.warn).toBe(true);
  });

  it('counts money at the rate of the log, else of the project', () => {
    const [money] = budgetUse({ budget_cents: 100_000, hourly_rate_cents: 5000 }, [log(2), log(1, 8000)]);
    expect(money).toMatchObject({ kind: 'money', used: 18_000, warn: false });
  });

  it('is empty without a budget', () => {
    expect(budgetUse({}, [log(1)])).toEqual([]);
  });
});
