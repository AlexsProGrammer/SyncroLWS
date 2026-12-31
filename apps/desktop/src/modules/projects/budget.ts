/** How much of a project's budget is used. */
import type { TrackedLog } from '@/core/tracking';
import type { ProjectAspectData } from '@syncrohws/shared-types';

export const WARN_AT = 0.8;

export interface BudgetUse {
  kind: 'hours' | 'money';
  used: number;
  budget: number;
  /** 1 = all of it. */
  ratio: number;
  warn: boolean;
}

/** Money counts all tracked time, at the rate of the log or else of the project. */
export function budgetUse(data: Partial<ProjectAspectData>, logs: TrackedLog[]): BudgetUse[] {
  const use = (kind: BudgetUse['kind'], used: number, budget: number): BudgetUse => ({
    kind,
    used,
    budget,
    ratio: used / budget,
    warn: used / budget >= WARN_AT,
  });
  const out: BudgetUse[] = [];
  if (data.budget_hours) {
    out.push(use('hours', logs.reduce((s, l) => s + l.seconds, 0) / 3600, data.budget_hours));
  }
  if (data.budget_cents) {
    const cents = logs.reduce((s, l) => s + (l.seconds * (l.rateCents || data.hourly_rate_cents || 0)) / 3600, 0);
    out.push(use('money', Math.round(cents), data.budget_cents));
  }
  return out;
}
