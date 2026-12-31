import { t } from '@/i18n';
import * as React from 'react';
import type { AspectEditorProps } from '@/registry/ToolRegistry';
import type { TimeLogAspectData } from '@syncrohws/shared-types';
import { Input } from '@/ui/components/input';
import { Switch } from '@/ui/components/switch';
import { Button } from '@/ui/components/button';
import { toLocalInput } from '@/lib/utils';
import { parseAmount } from '@/lib/money';
import { formatNumber } from '@/i18n/format';
import { usePrefs } from '@/store/prefsStore';
import { useDraft } from '@/ui/hooks/useDraft';
import { formatDuration, timesPatch } from './timeLog';

export function AspectEditor({ aspect, onChange, onRemove }: AspectEditorProps): React.ReactElement {
  const data = aspect.data as Partial<TimeLogAspectData>;
  const [invalid, setInvalid] = React.useState(false);
  const rate = useDraft(data.hourly_rate_cents ? formatNumber(data.hourly_rate_cents / 100, { useGrouping: false }) : '', (text) => {
    const cents = text.trim() ? parseAmount(text) : 0;
    if (cents !== null) onChange({ hourly_rate_cents: cents });
  });

  // The duration follows start and end.
  const setTimes = (start: string, end: string | null): void => {
    const patch = timesPatch(start, end);
    setInvalid(!patch);
    if (patch) onChange(patch);
  };

  return (
    <div className="flex flex-col gap-3 p-4">
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="text-xs font-medium text-muted-foreground">{t('Start')}</label>
          <Input
            type="datetime-local"
            value={data.start ? toLocalInput(data.start) : ''}
            onChange={(e) => e.target.value && setTimes(new Date(e.target.value).toISOString(), data.end ?? null)}
            className="h-9"
          />
        </div>
        <div>
          <label className="text-xs font-medium text-muted-foreground">{t('End')}</label>
          <Input
            type="datetime-local"
            value={data.end ? toLocalInput(data.end) : ''}
            onChange={(e) =>
              setTimes(data.start ?? new Date().toISOString(), e.target.value ? new Date(e.target.value).toISOString() : null)
            }
            className="h-9"
          />
        </div>
      </div>

      {invalid && (
        <p role="alert" className="text-xs text-red-700 dark:text-red-400">{t('The end is before the start. The times were not saved.')}</p>
      )}
      {data.duration_seconds != null && (
        <p className="text-xs text-muted-foreground">{t('Duration')}: {formatDuration(data.duration_seconds)}</p>
      )}

      <div>
        <label className="text-xs font-medium text-muted-foreground">{t('Project')}</label>
        <Input
          value={data.project ?? ''}
          onChange={(e) => onChange({ project: e.target.value })}
          className="h-9"
        />
      </div>

      <div>
        <label className="text-xs font-medium text-muted-foreground">{t('Window title')}</label>
        <Input
          value={data.window_title ?? ''}
          onChange={(e) => onChange({ window_title: e.target.value })}
          className="h-9"
        />
      </div>

      <div className="flex items-center justify-between">
        <label className="text-sm font-medium">{t('Billable')}</label>
        <Switch
          checked={data.billable ?? false}
          onCheckedChange={(v) => onChange({ billable: v })}
        />
      </div>

      <div>
        <label className="text-xs font-medium text-muted-foreground" htmlFor={`rate-${aspect.id}`}>
          {t('Hourly rate ({{currency}})', { currency: usePrefs.getState().currency })}
        </label>
        <Input
          id={`rate-${aspect.id}`}
          inputMode="decimal"
          value={rate.value}
          onChange={(e) => rate.change(e.target.value)}
          onFocus={rate.focus}
          onBlur={rate.blur}
          className="h-9"
        />
      </div>

      <div className="pt-2 border-t border-border">
        <Button variant="destructive" size="sm" onClick={onRemove}>
          {t('Remove time-log aspect')}
        </Button>
      </div>
    </div>
  );
}
