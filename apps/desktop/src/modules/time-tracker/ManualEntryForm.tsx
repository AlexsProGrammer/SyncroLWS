/**
 * ManualEntryForm — Hybrid-entity edition. Creates a new entity with a time_log aspect.
 */
import { formatDate } from '@/i18n/format';
import { reportError } from '@/core/feedback';
import { formatMoney, formatNumber } from '@/i18n/format';
import { parseAmount } from '@/lib/money';
import { usePrefs } from '@/store/prefsStore';
import { t } from '@/i18n';
import React, { useState, useCallback, useEffect } from 'react';
import { createEntity } from '@/core/entityStore';
import { findProjectByName, projectRate } from '@/core/projects';
import { useProjects } from '@/ui/hooks/useProjects';
import { SharedNotice } from '@/ui/components/ProjectPicker';
import { resolveToolInstance } from '@/core/toolInstances';
import { parseTimeLogDescription } from '@/core/time/logParser';
import { localDateKey } from '@/lib/date';
import { manualTimes } from './manualTimes';
import { loadKeywords } from '@/core/time/keywords';
import { Button } from '@/ui/components/button';
import { Switch } from '@/ui/components/switch';
import type { TimeLogAspectData } from '@syncrohws/shared-types';

interface ManualEntryFormProps {
  onSaved: () => void | Promise<void>;
  toolInstanceId?: string;
}

export function ManualEntryForm({ onSaved, toolInstanceId }: ManualEntryFormProps): React.ReactElement {
  const [description, setDescription] = useState('');
  const [project, setProject] = useState('');
  const [date, setDate] = useState(() => localDateKey());
  const [startTime, setStartTime] = useState('09:00');
  const [endTime, setEndTime] = useState('10:00');
  const [billable, setBillable] = useState(false);
  const [hourlyRate, setHourlyRate] = useState('');
  const [saving, setSaving] = useState(false);
  const projects = useProjects();
  const chosen = projects.find((p) => p.title.trim().toLocaleLowerCase() === project.trim().toLocaleLowerCase())?.id ?? null;
  const [defaultRate, setDefaultRate] = useState(0);
  useEffect(() => {
    void projectRate(chosen).then(setDefaultRate);
  }, [chosen]);
  const [success, setSuccess] = useState(false);

  const reset = useCallback(() => {
    setDescription('');
    setProject('');
    setDate(localDateKey());
    setStartTime('09:00');
    setEndTime('10:00');
    setBillable(false);
    setHourlyRate('');
  }, []);

  const handleSave = useCallback(async () => {
    if (!description.trim()) return;
    setSaving(true);
    setSuccess(false);

    try {
      const { start, end, seconds } = manualTimes(date, startTime, endTime);
      // The bucket tag is what the statistics count by.
      await loadKeywords();
      const parsed = parseTimeLogDescription(description.trim());

      const name = project.trim() || parsed.project;
      const found = await findProjectByName(name);
      // An empty rate means the rate of the project.
      const rateCents = (hourlyRate.trim() ? parseAmount(hourlyRate) : null) ?? (await projectRate(found?.id));

      const data: TimeLogAspectData = {
        start: start.toISOString(),
        end: end.toISOString(),
        duration_seconds: seconds,
        window_title: '',
        billable,
        hourly_rate_cents: rateCents,
        project: found?.title ?? name,
        manual: true,
      };

      await createEntity({
        core: { title: parsed.cleanText || description.trim(), tags: parsed.tags, parent_id: found?.id ?? null },
        aspects: [
          {
            aspect_type: 'time_log',
            data,
            tool_instance_id: await resolveToolInstance('time-tracker', toolInstanceId),
          },
        ],
      });

      setSuccess(true);
      reset();
      void onSaved();
      setTimeout(() => setSuccess(false), 2000);
    } catch (err) {
      reportError(t('The time entry was not saved'), err);
    } finally {
      setSaving(false);
    }
  }, [description, project, date, startTime, endTime, billable, hourlyRate, reset, onSaved, toolInstanceId]);

  const preview = date && startTime && endTime ? manualTimes(date, startTime, endTime) : null;
  const previewDuration = preview
    ? `${Math.floor(preview.seconds / 3600)}h ${Math.floor((preview.seconds % 3600) / 60)}m`
    : '—';
  const rate = (hourlyRate.trim() ? parseAmount(hourlyRate) : null) ?? defaultRate;
  const previewCost = preview && billable && rate > 0 ? Math.round((preview.seconds / 3600) * rate) : null;

  return (
    <div className="mx-auto max-w-lg">
      <h2 className="mb-4 text-base font-semibold text-foreground">{t('Add Manual Time Entry')}</h2>

      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <label className="text-xs font-medium text-muted-foreground">{t('Description *')}</label>
          <input
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={t('What did you work on?')}
            className="rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <label className="text-xs font-medium text-muted-foreground">{t('Project / Client')}</label>
          <input
            type="text"
            value={project}
            onChange={(e) => setProject(e.target.value)}
            placeholder={t('e.g. ClientX Website Redesign')}
            list="time-log-projects"
            className="rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
          />
        </div>

        <datalist id="time-log-projects">
          {projects.map((p) => (
            <option key={p.id} value={p.title} />
          ))}
        </datalist>
        <SharedNotice projectId={chosen} />

        <div className="grid grid-cols-3 gap-3">
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium text-muted-foreground">{t('Date')}</label>
            <input
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium text-muted-foreground">{t('Start time')}</label>
            <input
              type="time"
              value={startTime}
              onChange={(e) => setStartTime(e.target.value)}
              className="rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium text-muted-foreground">{t('End time')}</label>
            <input
              type="time"
              value={endTime}
              onChange={(e) => setEndTime(e.target.value)}
              className="rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
            />
          </div>
        </div>

        <div className="flex items-center gap-4 rounded-lg border border-border bg-muted/50 px-4 py-2.5">
          <div className="flex-1">
            <p className="text-xs text-muted-foreground">{t('Duration')}</p>
            <p className="font-mono text-lg font-semibold text-foreground">{previewDuration}</p>
            {preview?.nextDay && (
              <p className="text-xs text-amber-700 dark:text-amber-400">
                {t('Ends the next day,')}{' '}{formatDate(preview.end)}
              </p>
            )}
          </div>
          {previewCost !== null && (
            <div className="text-right">
              <p className="text-xs text-muted-foreground">{t('Estimated cost')}</p>
              <p className="font-mono text-lg font-semibold text-green-700 dark:text-green-400">{formatMoney(previewCost)}</p>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between rounded-lg border border-border bg-card px-4 py-3">
          <div className="flex flex-col gap-0.5">
            <p className="text-sm font-medium text-foreground">{t('Billable')}</p>
            <p className="text-xs text-muted-foreground">{t('Mark this entry as billable time')}</p>
          </div>
          <Switch checked={billable} onCheckedChange={setBillable} />
        </div>

        {billable && (
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium text-muted-foreground">
              {t('Hourly rate ({{currency}})', { currency: usePrefs.getState().currency })}
            </label>
            <input
              inputMode="decimal"
              value={hourlyRate}
              onChange={(e) => setHourlyRate(e.target.value)}
              placeholder={formatNumber((defaultRate || 7500) / 100, { minimumFractionDigits: 2, useGrouping: false })}
              className="rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
            />
          </div>
        )}

        <div className="flex items-center gap-3 pt-2">
          <Button onClick={() => void handleSave()} disabled={saving || !description.trim()}>
            {saving ? t('Saving…') : t('Add Entry')}
          </Button>
          <Button variant="outline" onClick={reset}>{t('Reset')}</Button>
          {success && <span className="text-sm text-green-700 dark:text-green-400">{t('✓ Entry added')}</span>}
        </div>
      </div>
    </div>
  );
}
