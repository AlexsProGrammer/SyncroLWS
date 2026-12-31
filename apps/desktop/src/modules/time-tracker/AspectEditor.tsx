import { t } from '@/i18n';
import * as React from 'react';
import type { AspectEditorProps } from '@/registry/ToolRegistry';
import type { TimeLogAspectData } from '@syncrohws/shared-types';
import { Input } from '@/ui/components/input';
import { Switch } from '@/ui/components/switch';
import { Button } from '@/ui/components/button';
import { toLocalInput } from '@/lib/utils';

export function AspectEditor({ aspect, onChange, onRemove }: AspectEditorProps): React.ReactElement {
  const data = aspect.data as Partial<TimeLogAspectData>;

  return (
    <div className="flex flex-col gap-3 p-4">
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="text-xs font-medium text-muted-foreground">{t('Start')}</label>
          <Input
            type="datetime-local"
            value={data.start ? toLocalInput(data.start) : ''}
            onChange={(e) => onChange({ start: e.target.value ? new Date(e.target.value).toISOString() : new Date().toISOString() })}
            className="h-9"
          />
        </div>
        <div>
          <label className="text-xs font-medium text-muted-foreground">{t('End')}</label>
          <Input
            type="datetime-local"
            value={data.end ? toLocalInput(data.end) : ''}
            onChange={(e) => onChange({ end: e.target.value ? new Date(e.target.value).toISOString() : null })}
            className="h-9"
          />
        </div>
      </div>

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
        <label className="text-xs font-medium text-muted-foreground">{t('Hourly rate (cents)')}</label>
        <Input
          type="number"
          min={0}
          value={data.hourly_rate_cents ?? 0}
          onChange={(e) => onChange({ hourly_rate_cents: Number(e.target.value) || 0 })}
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
