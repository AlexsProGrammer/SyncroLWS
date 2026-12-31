/** Days off and the reminder of a habit. */
import * as React from 'react';
import { t } from '@/i18n';
import { formatDate } from '@/i18n/format';
import { usePrefs } from '@/store/prefsStore';
import { isOff, periodKey } from '@/core/habitPeriod';
import { Button } from '@/ui/components/button';
import { Input } from '@/ui/components/input';
import type { HabitAspectData } from '@syncrohws/shared-types';

export function ScheduleFields({
  data,
  onChange,
}: {
  data: Partial<HabitAspectData>;
  onChange: (patch: Partial<HabitAspectData>) => void;
}): React.ReactElement {
  const id = React.useId();
  const weekStart = usePrefs((s) => s.weekStart);
  const frequency = data.frequency ?? 'daily';
  const daysOff = data.days_off ?? [];
  const key = periodKey(frequency);
  const skipped = data.skipped ?? [];
  const skippedNow = skipped.includes(key);
  return (
    <div className="flex flex-col gap-3">
      {frequency === 'daily' && (
        <div>
          <p className="mb-1 text-xs font-medium text-muted-foreground">{t('Days off (they do not break a streak)')}</p>
          <div role="group" aria-label={t('Days off (they do not break a streak)')} className="flex flex-wrap gap-1">
            {Array.from({ length: 7 }, (_, i) => (weekStart + i) % 7).map((day) => {
              const off = daysOff.includes(day);
              return (
                <Button
                  key={day}
                  type="button"
                  size="sm"
                  variant={off ? 'default' : 'outline'}
                  aria-pressed={off}
                  className="h-8 px-2"
                  onClick={() => onChange({ days_off: off ? daysOff.filter((d) => d !== day) : [...daysOff, day] })}
                >
                  {/* 4 January 2026 was a Sunday. */}
                  {formatDate(new Date(2026, 0, 4 + day), { weekday: 'short' })}
                </Button>
              );
            })}
          </div>
        </div>
      )}
      <Button
        type="button"
        size="sm"
        variant="outline"
        aria-pressed={skippedNow}
        disabled={!skippedNow && isOff(data)}
        onClick={() => onChange({ skipped: skippedNow ? skipped.filter((s) => s !== key) : [...skipped, key] })}
      >
        {frequency === 'daily'
          ? skippedNow ? t('Today is off – undo') : t('Take today off')
          : skippedNow ? t('This week is off – undo') : t('Take this week off')}
      </Button>
      <div>
        <label htmlFor={id} className="mb-1 block text-xs font-medium text-muted-foreground">{t('Reminder at')}</label>
        <Input
          id={id}
          type="time"
          value={data.reminder_time ?? ''}
          onChange={(e) => onChange({ reminder_time: e.target.value || null })}
          className="h-9 w-32"
        />
        {data.reminder_time && <p className="mt-1 text-xs text-muted-foreground">{t('Reminders only work while the app is running.')}</p>}
      </div>
    </div>
  );
}
