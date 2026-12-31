import { t } from '@/i18n';
import * as React from 'react';
import type { AspectEditorProps } from '@/registry/ToolRegistry';
import type { CalendarEventAspectData } from '@syncrohws/shared-types';
import { Input } from '@/ui/components/input';
import { Switch } from '@/ui/components/switch';
import { Button } from '@/ui/components/button';
import { toLocalInput } from '@/lib/utils';
import { addDaysToKey, localDateKey, parseDateKey } from '@/lib/date';
import { formatDate } from '@/i18n/format';
import { usePrefs } from '@/store/prefsStore';
import { buildRule, parseRepeat, startOf, type Repeat } from './repeat';
import { readTimes, toStored } from './eventData';

const field = 'h-9 w-full rounded-md border border-border bg-background px-2 text-sm';

function RepeatFields({
  rule,
  skipped,
  startDay,
  onChange,
}: {
  rule: string | null;
  skipped: string[];
  startDay: string;
  onChange: (patch: Record<string, unknown>) => void;
}): React.ReactElement {
  const id = React.useId();
  const parsed = rule ? parseRepeat(rule) : null;
  const [custom, setCustom] = React.useState(false);
  const mode = custom || (rule && !parsed) ? 'custom' : (parsed?.freq ?? 'none');
  const set = (repeat: Repeat): void => onChange({ recurrence_rule: buildRule(repeat) });

  const choose = (value: string): void => {
    setCustom(value === 'custom');
    if (value === 'none') onChange({ recurrence_rule: null, exdates: [] });
    else if (value !== 'custom') {
      set({
        freq: value as Repeat['freq'],
        days: value === 'weekly' ? [parseDateKey(startDay).getDay()] : [],
        until: parsed?.until ?? null,
      });
    }
  };

  // 4 January 2026 was a Sunday.
  const weekday = (day: number) => formatDate(new Date(2026, 0, 4 + day), { weekday: 'short' });
  const weekStart = usePrefs((s) => s.weekStart);

  return (
    <div className="flex flex-col gap-2">
      <div>
        <label className="text-xs font-medium text-muted-foreground" htmlFor={id}>{t('Repeat')}</label>
        <select id={id} className={field} value={mode} onChange={(e) => choose(e.target.value)}>
          <option value="none">{t('Does not repeat')}</option>
          <option value="daily">{t('Daily')}</option>
          <option value="weekly">{t('Weekly')}</option>
          <option value="monthly">{t('Monthly')}</option>
          <option value="custom">{t('Custom rule')}</option>
        </select>
      </div>

      {mode === 'weekly' && parsed && (
        <div role="group" aria-label={t('Weekdays')} className="flex flex-wrap gap-1">
          {Array.from({ length: 7 }, (_, i) => (weekStart + i) % 7).map((day) => {
            const on = parsed.days.includes(day);
            return (
              <Button
                key={day}
                size="sm"
                variant={on ? 'default' : 'outline'}
                aria-pressed={on}
                className="h-8 px-2"
                onClick={() => {
                  const days = on ? parsed.days.filter((d) => d !== day) : [...parsed.days, day];
                  if (days.length) set({ ...parsed, days });
                }}
              >
                {weekday(day)}
              </Button>
            );
          })}
        </div>
      )}

      {parsed && mode !== 'custom' && (
        <div>
          <label className="text-xs font-medium text-muted-foreground" htmlFor={`${id}-until`}>{t('Ends on (optional)')}</label>
          <Input
            id={`${id}-until`}
            type="date"
            min={startDay}
            value={parsed.until ?? ''}
            onChange={(e) => {
              const until = e.target.value;
              if (!until || until >= startDay) set({ ...parsed, until: until || null });
            }}
            className="h-9"
          />
        </div>
      )}

      {mode === 'custom' && (
        <Input
          aria-label={t('Recurrence (RRULE)')}
          value={rule ?? ''}
          onChange={(e) => onChange({ recurrence_rule: e.target.value || null })}
          placeholder={t('FREQ=WEEKLY;BYDAY=MO,WE,FR')}
          className="h-9 font-mono text-xs"
        />
      )}

      {rule && skipped.length > 0 && (
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className="min-w-0 flex-1">
            {t('Skipped dates: {{dates}}', { dates: skipped.map((d) => formatDate(parseDateKey(d))).join(', ') })}
          </span>
          <Button size="sm" variant="outline" className="h-7" onClick={() => onChange({ exdates: [] })}>
            {t('Restore')}
          </Button>
        </div>
      )}
    </div>
  );
}

export function AspectEditor({ aspect, onChange, onRemove }: AspectEditorProps): React.ReactElement {
  const data = aspect.data as Partial<CalendarEventAspectData>;
  const times = readTimes(data);

  function setAllDay(allDay: boolean): void {
    if (allDay) {
      onChange({ ...toStored(new Date(times.start), new Date(times.end), true) });
      return;
    }
    const start = parseDateKey(times.start);
    start.setHours(9);
    const end = parseDateKey(addDaysToKey(times.end, -1));
    end.setHours(10);
    onChange({ ...toStored(start, end, false) });
  }

  function setStart(value: string): void {
    if (times.all_day) {
      const end = times.end > value ? times.end : addDaysToKey(value, 1);
      onChange({ start: value, end, all_day: true });
    } else {
      onChange({ start: new Date(value).toISOString(), end: times.end, all_day: false });
    }
  }

  function setEnd(value: string): void {
    if (times.all_day) {
      const last = value < times.start ? times.start : value;
      onChange({ start: times.start, end: addDaysToKey(last, 1), all_day: true });
    } else {
      onChange({ start: times.start, end: new Date(value).toISOString(), all_day: false });
    }
  }

  return (
    <div className="flex flex-col gap-3 p-4">
      <div className="flex items-center justify-between">
        <label className="text-sm font-medium">{t('All-day')}</label>
        <Switch checked={times.all_day} onCheckedChange={setAllDay} />
      </div>

      <div>
        <label className="text-xs font-medium text-muted-foreground">{t('Start')}</label>
        <Input
          type={times.all_day ? 'date' : 'datetime-local'}
          value={times.all_day ? times.start : toLocalInput(times.start)}
          onChange={(e) => e.target.value && setStart(e.target.value)}
          className="h-9"
        />
      </div>

      <div>
        <label className="text-xs font-medium text-muted-foreground">{t('End')}</label>
        <Input
          type={times.all_day ? 'date' : 'datetime-local'}
          // The stored end of an all-day event is the day after the last one.
          value={times.all_day ? addDaysToKey(times.end, -1) : toLocalInput(times.end)}
          onChange={(e) => e.target.value && setEnd(e.target.value)}
          className="h-9"
        />
      </div>

      <div>
        <label className="text-xs font-medium text-muted-foreground">{t('Location')}</label>
        <Input
          value={data.location ?? ''}
          onChange={(e) => onChange({ location: e.target.value })}
          className="h-9"
        />
      </div>

      <RepeatFields
        rule={data.recurrence_rule ?? null}
        skipped={data.exdates ?? []}
        startDay={localDateKey(startOf(times))}
        onChange={onChange}
      />

      <div>
        <label className="text-xs font-medium text-muted-foreground" htmlFor={`reminder-${aspect.id}`}>{t('Reminder')}</label>
        <select
          id={`reminder-${aspect.id}`}
          className={field}
          value={data.reminder_minutes ?? ''}
          onChange={(e) => onChange({ reminder_minutes: e.target.value === '' ? null : Number(e.target.value) })}
        >
          <option value="">{t('None')}</option>
          <option value="0">{t('At the start')}</option>
          {[5, 10, 30].map((m) => (
            <option key={m} value={m}>
              {t('{{count}} minutes before', { count: m })}
            </option>
          ))}
          <option value="60">{t('1 hour before')}</option>
          <option value="1440">{t('1 day before')}</option>
        </select>
        {data.reminder_minutes != null && (
          <p className="mt-1 text-xs text-muted-foreground">
            {t('Reminders only work while the app is running.')}
            {times.all_day ? ` ${t('All-day events count as starting at 09:00.')}` : ''}
          </p>
        )}
      </div>

      <div className="pt-2 border-t border-border">
        <Button variant="destructive" size="sm" onClick={onRemove}>
          {t('Remove calendar aspect')}
        </Button>
      </div>
    </div>
  );
}
