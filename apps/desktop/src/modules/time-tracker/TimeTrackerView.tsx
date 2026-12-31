/**
 * TimeTrackerView — the timer (see `timerStore`), the newest logs and manual
 * entry. Reports are in Time Intelligence. `core.title` is the description of a log.
 */
import React, { useEffect, useState, useCallback, useRef } from 'react';
import { eventBus } from '@/core/events';
import { useEntityEvents } from '@/ui/hooks/useEntityEvents';
import {
  listByAspect,
  updateAspect,
  updateCore,
} from '@/core/entityStore';
import { projectRate, setProject } from '@/core/projects';
import { toLocalInput } from '@/lib/utils';
import { useTimerStore } from '@/store/timerStore';
import { startOfLocalDay } from '@/lib/date';
import { secondsSince, useNow } from '@/lib/useNow';
import { Button } from '@/ui/components/button';
import { Badge } from '@/ui/components/badge';
import { Tabs, TabsContent } from '@/ui/components/tabs';
import { ProjectChip, ProjectSelect, SharedNotice } from '@/ui/components/ProjectPicker';
import { useProjects } from '@/ui/hooks/useProjects';
import { VirtualList } from '@/ui/components/VirtualList';
import { EntityRowContextMenu } from '@/ui/components/EntityRowContextMenu';
import type { TimeLogAspectData } from '@syncrohws/shared-types';
import { ManualEntryForm } from './ManualEntryForm';
import { deleteWithUndo } from '@/core/trash';
import { run, reportError } from '@/core/feedback';
import { applyFilters, useFilters, isFiltered } from '@/core/filters';
import { useCurrentList } from '@/store/detailStore';
import { ToolToolbar } from '@/ui/components/ToolToolbar';
import { IconButton } from '@/ui/components/IconButton';
import { Pencil, Play, Square, Trash2 } from 'lucide-react';
import { formatDate, formatTime } from '@/i18n/format';
import { t } from '@/i18n';
import { formatDuration, timesPatch, toItem, type TimeLogItem, type TimeLogPayload } from './timeLog';
import { ForecastPredictor } from '@/ui/components/ForecastPredictor';

export { formatDuration };
export type { TimeLogItem, TimeLogPayload };

const PAGE = 50;

// ── Component ─────────────────────────────────────────────────────────────────

export function TimeTrackerView({ toolInstanceId }: { toolInstanceId?: string }): React.ReactElement {
  const [currentWindow, setCurrentWindow] = useState<string>('—');
  const [activeDesc, setActiveDesc] = useState('');
  const [activeProject, setActiveProject] = useState<string | null>(null);
  const projects = useProjects();
  // `[Na` suggests projects; a complete `[Name]` shows whether it is shared.
  const typing = /^\[([^\]]*)$/.exec(activeDesc)?.[1]?.toLocaleLowerCase();
  const suggestions = typing === undefined ? [] : projects.filter((p) => p.title.toLocaleLowerCase().includes(typing)).slice(0, 6);
  const named = /^\[([^\]]+)\]/.exec(activeDesc)?.[1]?.trim().toLocaleLowerCase();
  const namedProject = named ? (projects.find((p) => p.title.trim().toLocaleLowerCase() === named)?.id ?? null) : null;
  const [logs, setLogs] = useState<TimeLogItem[]>([]);
  const [shown, setShown] = useState(PAGE);
  const [hasMore, setHasMore] = useState(false);
  const [today, setToday] = useState<TimeLogItem[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const running = useTimerStore((s) => s.running);
  const isTracking = running !== null;
  const now = useNow(isTracking);
  const elapsed = running ? secondsSince(running.start, now) : 0;
  const [tab, setTab] = useState('timer');
  const [filters, setFilters] = useFilters(toolInstanceId ?? 'time-tracker');
  const shownLogs = applyFilters(logs, filters, (log) => ({
    text: log.payload.description,
    tags: log.tags,
    project: log.projectId,
    date: log.payload.start,
  }));
  useCurrentList(shownLogs.map((log) => log.id));

  // ── Load logs ─────────────────────────────────────────────────────────────

  const loadLogs = useCallback(async (): Promise<void> => {
    try {
      const scope = { tool_instance_id: toolInstanceId ?? null };
      const newest = { field: 'start', direction: 'desc' } as const;
      // One more than shown tells whether there is more to scroll to.
      const rows = await listByAspect('time_log', { ...scope, orderBy: newest, limit: shown + 1 });
      setHasMore(rows.length > shown);
      setLogs(rows.slice(0, shown).map(toItem));
      const todays = await listByAspect('time_log', { ...scope, from: startOfLocalDay().toISOString() });
      setToday(todays.map(toItem));
    } catch (err) {
      reportError(t("The time logs couldn't be loaded. Please try again."), err);
    }
  }, [toolInstanceId, shown]);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  // Window change listener
  useEffect(() => {
    const handler = ({ window_title }: { window_title: string }): void => {
      setCurrentWindow(window_title);
    };
    eventBus.on('tracker:window-changed', handler);
    return () => {
      eventBus.off('tracker:window-changed', handler);
    };
  }, []);

  // Reload on entity changes
  useEntityEvents(loadLogs, { aspectType: 'time_log' });

  const onScroll = (el: HTMLElement): void => {
    if (hasMore && el.scrollHeight - el.scrollTop - el.clientHeight < 200) {
      setHasMore(false); // until the next load says otherwise
      setShown((n) => n + PAGE);
    }
  };

  // ── Start and stop ────────────────────────────────────────────────────────

  const startTracking = useCallback(async (): Promise<void> => {
    const started = await run(
      () =>
        useTimerStore.getState().start({
          title: activeDesc,
          windowTitle: currentWindow === '—' ? '' : currentWindow,
          toolInstanceId,
          projectId: activeProject ?? undefined,
        }),
      { error: t("The timer couldn't be started. Please try again.") },
    );
    if (started) setActiveDesc('');
  }, [currentWindow, activeDesc, activeProject, toolInstanceId]);

  const stopTracking = useCallback(async (): Promise<void> => {
    await run(() => useTimerStore.getState().stop(), { error: t("The timer couldn't be stopped. Please try again."), retry: true });
  }, []);

  // ── Delete log ────────────────────────────────────────────────────────────

  const deleteLog = useCallback((coreId: string) => deleteWithUndo(coreId, 'time_log'), []);

  // ── Update log (inline edit: billable, project, description) ──────────────

  const updateLog = useCallback(
    async (coreId: string, aspectId: string, updates: Partial<TimeLogPayload>) => {
      try {
        if (updates.start !== undefined) {
          const times = timesPatch(updates.start, updates.end ?? null);
          if (!times) throw new Error(t('The end is before the start. The times were not saved.'));
          await updateAspect(aspectId, { data: times });
        }
        if (updates.description !== undefined) {
          await updateCore(coreId, { title: updates.description });
        }
        const aspectUpdates: Partial<TimeLogAspectData> = {};
        if (updates.project !== undefined) aspectUpdates.project = updates.project;
        if (updates.billable !== undefined) aspectUpdates.billable = updates.billable;
        if (updates.hourly_rate_cents !== undefined) aspectUpdates.hourly_rate_cents = updates.hourly_rate_cents;
        if (updates.window_title !== undefined) aspectUpdates.window_title = updates.window_title;
        if (Object.keys(aspectUpdates).length > 0) {
          await updateAspect(aspectId, { data: aspectUpdates });
        }
        setEditingId(null);
        await loadLogs();
      } catch (err) {
        reportError(t("The time log couldn't be saved. Please try again."), err);
      }
    },
    [loadLogs],
  );

  // ── Today stats ───────────────────────────────────────────────────────────

  const todayStats = {
    count: today.length,
    totalSeconds: today.reduce((acc, l) => acc + (l.payload.duration_seconds ?? 0), 0),
    billableSeconds: today
      .filter((l) => l.payload.billable)
      .reduce((acc, l) => acc + (l.payload.duration_seconds ?? 0), 0),
  };

  // ── Open in detail sheet ──────────────────────────────────────────────────

  const openDetail = useCallback((coreId: string) => {
    eventBus.emit('nav:open-detail-sheet', { id: coreId, initialAspectType: 'time_log' });
  }, []);

  return (
    <div className="flex flex-1 min-h-0 flex-col overflow-hidden">
      <ToolToolbar
        instances={{ toolId: 'time-tracker', instanceId: toolInstanceId }}
        views={{
          value: tab,
          onChange: setTab,
          options: [
            { id: 'timer', label: t('Timer') },
            { id: 'manual', label: t('Manual entry') },
          ],
        }}
        filters={tab === 'timer' ? { value: filters, onChange: setFilters, text: true, tags: logs.flatMap((l) => l.tags), project: true, date: true } : undefined}
        primaryAction={{ label: t('Time entry'), onClick: () => setTab('manual') }}
      />
      <Tabs value={tab} onValueChange={setTab} className="flex flex-1 flex-col overflow-hidden">
        <p className="flex justify-end gap-3 px-4 pt-2 text-xs text-muted-foreground">
          <span>{t('Today: {{time}}', { time: formatDuration(todayStats.totalSeconds) })}</span>
          {todayStats.billableSeconds > 0 && (
            <span>{t('Billable: {{time}}', { time: formatDuration(todayStats.billableSeconds) })}</span>
          )}
          <span>{t('{{count}} entries', { count: todayStats.count })}</span>
          <span>{t('Reports are in Time Intelligence.')}</span>
        </p>

        {/* ── Timer Tab ──────────────────────────────────────────────── */}
        <TabsContent value="timer" className="data-[state=active]:flex min-h-0 flex-1 flex-col gap-4 overflow-hidden p-4">
          <section className="rounded-lg border border-border bg-card px-4 py-3">
            <p className="mb-1 text-xs font-medium uppercase tracking-widest text-muted-foreground">
              {t('Active window')}
            </p>
            <p className="truncate font-mono text-sm text-foreground">{currentWindow}</p>
          </section>

          <section className="rounded-xl border-2 border-border bg-card p-6">
            <div className="flex flex-col gap-3">
              <ForecastPredictor
                value={activeDesc}
                onChange={setActiveDesc}
                disabled={isTracking}
                onAccept={(project) => {
                  if (project && !activeDesc.startsWith(`[${project}]`)) {
                    setActiveDesc(`[${project}] ${activeDesc}`.trim());
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !isTracking) void startTracking();
                }}
              />
              {suggestions.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {suggestions.map((p) => (
                    <Button key={p.id} variant="outline" size="sm" className="h-6 text-xs" onClick={() => setActiveDesc(`[${p.title}] `)}>
                      {p.title}
                    </Button>
                  ))}
                </div>
              )}
              <div className="flex items-center justify-end gap-4">
                {!isTracking && (
                  <div className="mr-auto">
                    <ProjectSelect value={activeProject} onChange={setActiveProject} />
                    {!activeProject && <SharedNotice projectId={namedProject} />}
                  </div>
                )}
                <div className="min-w-[100px] text-center">
                  <p className="font-mono text-2xl font-bold tabular-nums text-foreground">
                    {formatDuration(elapsed)}
                  </p>
                </div>

                <Button
                  onClick={isTracking ? () => void stopTracking() : () => void startTracking()}
                  size="lg"
                  className={
                    isTracking
                      ? 'min-w-[80px] bg-destructive text-destructive-foreground hover:bg-destructive/90'
                      : 'min-w-[80px] bg-green-700 text-white hover:bg-green-800'
                  }
                >
                  <span className="flex items-center gap-1.5">
                    {isTracking ? <Square className="h-4 w-4 fill-current" aria-hidden /> : <Play className="h-4 w-4 fill-current" aria-hidden />}
                    {isTracking ? t('Stop') : t('Start')}
                  </span>
                </Button>
              </div>
            </div>

            {isTracking && (
              <p className="mt-2 truncate text-xs text-muted-foreground">
                {t('Tracking: {{title}}', { title: running?.title })}
              </p>
            )}
          </section>

          <section className="flex min-h-0 flex-1 flex-col gap-2">
            <div className="flex items-center justify-between">
              <p className="text-xs font-medium uppercase tracking-widest text-muted-foreground">
                {t('Recent time logs')}
              </p>
            </div>

            {shownLogs.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">
                {isFiltered(filters) && logs.length > 0
                  ? t('No results for these filters.')
                  : t('No time logs yet. Start the timer above or add a manual entry.')}
              </p>
            ) : (
                            <VirtualList
                items={shownLogs}
                rowHeight={editingId ? 168 : 64}
                getKey={(log) => log.aspectId}
                onScroll={onScroll}
                className="min-h-0 flex-1"
              >
                {(log) => (
                  <TimeLogRow
                    log={log}
                    isEditing={editingId === log.id}
                    onEdit={() => setEditingId(log.id)}
                    onCancelEdit={() => setEditingId(null)}
                    onUpdate={updateLog}
                    onDelete={deleteLog}
                    onOpen={() => openDetail(log.id)}
                  />
                )}
              </VirtualList>
            )}
          </section>
        </TabsContent>

        <TabsContent value="manual" className="data-[state=active]:flex flex-1 flex-col overflow-auto p-4">
          <ManualEntryForm onSaved={loadLogs} toolInstanceId={toolInstanceId} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

// ── TimeLogRow ────────────────────────────────────────────────────────────────

interface TimeLogRowProps {
  log: TimeLogItem;
  isEditing: boolean;
  onEdit: () => void;
  onCancelEdit: () => void;
  onUpdate: (coreId: string, aspectId: string, updates: Partial<TimeLogPayload>) => Promise<void>;
  onDelete: (coreId: string) => Promise<void>;
  onOpen: () => void;
}

function TimeLogRow({ log, isEditing, onEdit, onCancelEdit, onUpdate, onDelete, onOpen }: TimeLogRowProps): React.ReactElement {
  const { payload } = log;
  const [desc, setDesc] = useState(payload.description);
  const [billable, setBillable] = useState(payload.billable);
  const [start, setStart] = useState(() => toLocalInput(payload.start));
  const [end, setEnd] = useState(() => (payload.end ? toLocalInput(payload.end) : ''));
  // A running log has no end; its times are changed in the details.
  const valid = !payload.end || (!!start && !!end && new Date(end) >= new Date(start));

  if (isEditing) {
    return (
      <div className="rounded-lg border-2 border-primary/30 bg-card p-3">
        <div className="flex flex-col gap-2">
          <input
            type="text"
            value={desc}
            onChange={(e) => setDesc(e.target.value)}
            placeholder={t('Description')}
            aria-label={t('Description')}
            className="rounded border border-border bg-background px-2 py-1.5 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
          />
          {payload.end && (
            <div className="flex items-center gap-2">
              <input type="datetime-local" aria-label={t('Start')} value={start} onChange={(e) => setStart(e.target.value)} className="min-w-0 flex-1 rounded border border-border bg-background px-2 py-1 text-xs" />
              <input type="datetime-local" aria-label={t('End')} value={end} onChange={(e) => setEnd(e.target.value)} className="min-w-0 flex-1 rounded border border-border bg-background px-2 py-1 text-xs" />
              {!valid && <span role="alert" className="text-xs text-red-700 dark:text-red-400">{t('The end is before the start.')}</span>}
            </div>
          )}
          <div className="flex items-center gap-2">
            <div className="flex-1">
              <ProjectSelect value={log.projectId} onChange={(id) => void setProject(log.id, id)} />
            </div>
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={billable}
                onChange={(e) => setBillable(e.target.checked)}
                className="rounded"
              />
              {t('Billable')}
            </label>
          </div>
          <div className="flex items-center gap-2 justify-end">
            <Button variant="ghost" size="sm" onClick={onCancelEdit} className="h-7 text-xs">
              {t('Cancel')}
            </Button>
            <Button
              size="sm"
              className="h-7 text-xs"
              disabled={!valid}
              onClick={() =>
                void (async () => {
                  // Unchanged times are not written, so that seconds are kept.
                  const moved = payload.end && (start !== toLocalInput(payload.start) || end !== toLocalInput(payload.end));
                  const rate = billable && !payload.hourly_rate_cents ? await projectRate(log.projectId) : 0;
                  await onUpdate(log.id, log.aspectId, {
                    description: desc.trim(),
                    billable,
                    ...(rate ? { hourly_rate_cents: rate } : {}),
                    ...(moved ? { start: new Date(start).toISOString(), end: new Date(end).toISOString() } : {}),
                  });
                })()
              }
            >
              {t('Save')}
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <EntityRowContextMenu
      entityId={log.id}
      existingTypes={['time_log']}
      openInitialAspectType="time_log"
      onDelete={() => void onDelete(log.id)}
    >
    <div className="group flex items-center gap-3 rounded-lg border border-border bg-card px-3 py-2.5 text-sm transition-colors hover:border-border/80">
      <div
        className={`h-8 w-1 shrink-0 rounded-full ${payload.billable ? 'bg-green-500' : 'bg-muted'}`}
        title={payload.billable ? t('Billable') : t('Not billable')}
      />

      <div
        className="flex flex-1 cursor-pointer flex-col gap-0.5 overflow-hidden"
        onClick={onOpen}
      >
        <div className="flex items-center gap-2">
          <p className="truncate font-medium text-foreground">{payload.description}</p>
          {payload.manual && (
            <Badge variant="outline" className="px-1 text-xs">{t('Manual')}</Badge>
          )}
          {payload.billable && (
            <Badge variant="secondary" className="bg-green-500/10 px-1 text-xs text-green-800 dark:text-green-300">{t('Billable')}</Badge>
          )}
        </div>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <ProjectChip entityId={log.id} projectId={log.projectId} name={payload.project} />
          {payload.window_title && <span className="truncate">{payload.window_title}</span>}
        </div>
      </div>

      <div className="shrink-0 text-right">
        <p className="font-mono text-xs font-medium text-foreground">
          {payload.duration_seconds != null
            ? formatDuration(payload.duration_seconds)
            : t('in progress')}
        </p>
        <p className="text-xs text-muted-foreground">
          {formatDate(payload.start, { month: 'short', day: 'numeric' })} {formatTime(payload.start)}
          {payload.end ? ` → ${formatTime(payload.end)}` : ''}
        </p>
      </div>

      <div className="flex shrink-0 items-center gap-1">
        <IconButton label={t('Edit')} onClick={onEdit}>
          <Pencil className="h-3.5 w-3.5" aria-hidden />
        </IconButton>
        <IconButton label={t('Delete')} className="hover:text-destructive" onClick={() => void onDelete(log.id)}>
          <Trash2 className="h-3.5 w-3.5" aria-hidden />
        </IconButton>
      </div>
    </div>
    </EntityRowContextMenu>
  );
}
