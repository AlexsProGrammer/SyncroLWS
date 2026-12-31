import * as React from 'react';
import { AlertTriangle } from 'lucide-react';
import { t } from '@/i18n';
import { formatMoney, formatNumber } from '@/i18n/format';
import type { BudgetUse } from './budget';

export function BudgetBar({ use }: { use: BudgetUse }): React.ReactElement {
  const amount = (n: number) =>
    use.kind === 'money' ? formatMoney(n) : `${formatNumber(n, { maximumFractionDigits: 1 })} h`;
  const percent = Math.round(use.ratio * 100);
  const text = t('{{used}} of {{budget}} ({{percent}} %)', { used: amount(use.used), budget: amount(use.budget), percent });
  return (
    <div className="w-full">
      <div className={`flex items-center gap-1 text-xs ${use.warn ? 'font-medium text-red-700 dark:text-red-400' : 'text-muted-foreground'}`}>
        {use.warn && <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden />}
        <span>
          {use.kind === 'money' ? t('Budget (money)') : t('Budget (hours)')}: {text}
          {use.warn && ` – ${use.ratio > 1 ? t('over budget') : t('budget nearly used up')}`}
        </span>
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
        <div className={`h-full ${use.warn ? 'bg-red-600' : 'bg-primary'}`} style={{ width: `${Math.min(100, percent)}%` }} />
      </div>
    </div>
  );
}
