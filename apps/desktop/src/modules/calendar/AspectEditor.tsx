import { t } from '@/i18n';
import * as React from 'react';
import type { AspectEditorProps } from '@/registry/ToolRegistry';
import type { CalendarEventAspectData } from '@syncrohws/shared-types';
import { Input } from '@/ui/components/input';
import { Switch } from '@/ui/components/switch';
import { Button } from '@/ui/components/button';
import { toLocalInput } from '@/lib/utils';
import { addDaysToKey, parseDateKey } from '@/lib/date';
import { readTimes, toStored } from './eventData';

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

      <div>
        <label className="text-xs font-medium text-muted-foreground">{t('Recurrence (RRULE)')}</label>
        <Input
          value={data.recurrence_rule ?? ''}
          onChange={(e) => onChange({ recurrence_rule: e.target.value || null })}
          placeholder={t('FREQ=WEEKLY;BYDAY=MO,WE,FR')}
          className="h-9 font-mono text-xs"
        />
      </div>

      <div className="pt-2 border-t border-border">
        <Button variant="destructive" size="sm" onClick={onRemove}>
          {t('Remove calendar aspect')}
        </Button>
      </div>
    </div>
  );
}
