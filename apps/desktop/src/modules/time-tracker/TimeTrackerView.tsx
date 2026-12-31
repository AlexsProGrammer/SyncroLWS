/**
 * TimeTrackerView — the timer (see `timerStore`), the newest logs, manual entry
 * and reports. `core.title` is the description of a log.
 */
import React, { useEffect, useState, useCallback, useRef } from 'react';
import { eventBus } from '@/core/events';
import { useEntityEvents } from '@/ui/hooks/useEntityEvents';
import {
  listByAspect,
  softDeleteEntity,
  updateAspect,
  updateCore,
} from '@/core/entityStore';
import { setProject } from '@/core/projects';
import { useTimerStore } from '@/store/timerStore';
import { startOfLocalDay } from '@/lib/date';
import { secondsSince, useNow } from '@/lib/useNow';
import { Button } from '@/ui/components/button';
import { Badge } from '@/ui/components/badge';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/ui/components/tabs';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/ui/components/tooltip';
import { ProjectChip, ProjectSelect, SharedNotice } from '@/ui/components/ProjectPicker';
import { useProjects } from '@/ui/hooks/useProjects';
import { VirtualList } from '@/ui/components/VirtualList';
import { EntityRowContextMenu } from '@/ui/components/EntityRowContextMenu';
import type { TimeLogAspectData } from '@syncrohws/shared-types';
import { ManualEntryForm } from './ManualEntryForm';
import { TimeTrackerReports } from './TimeTrackerReports';
import { formatDuration, toItem, type TimeLogItem, type TimeLogPayload } from './timeLog';
import { ForecastPredictor } from '@/ui/components/ForecastPredictor';

export { formatDuration };
export type { TimeLogItem, TimeLogPayload };

const PAGE = 50;

// ── Helpers ───────────────────────────────────────────────────────────────────

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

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
      console.error('[time-tracker] load failed:', err);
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
    try {
      await useTimerStore.getState().start({
        title: activeDesc,
        windowTitle: currentWindow === '—' ? '' : currentWindow,
        toolInstanceId,
        projectId: activeProject ?? undefined,
      });
      setActiveDesc('');
    } catch (err) {
      console.error('[time-tracker] start failed:', err);
    }
  }, [currentWindow, activeDesc, activeProject, toolInstanceId]);

  const stopTracking = useCallback(async (): Promise<void> => {
    try {
      await useTimerStore.getState().stop();
    } catch (err) {
      console.error('[time-tracker] stop failed:', err);
    }
  }, []);

  // ── Delete log ────────────────────────────────────────────────────────────

  const deleteLog = useCallback(async (coreId: string) => {
    try {
      await softDeleteEntity(coreId);
    } catch (err) {
      console.error('[time-tracker] delete failed:', err);
    }
  }, []);

  // ── Update log (inline edit: billable, project, description) ──────────────

  const updateLog = useCallback(
    async (coreId: string, aspectId: string, updates: Partial<TimeLogPayload>) => {
      try {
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
        console.error('[time-tracker] update failed:', err);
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
      <Tabs defaultValue="timer" className="flex flex-1 flex-col overflow-hidden">
        <div className="flex items-center justify-between border-b border-border px-4 pt-3 pb-0">
          <TabsList className="h-9">
            <TabsTrigger value="timer" className="text-xs">Timer</TabsTrigger>
            <TabsTrigger value="manual" className="text-xs">Manual Entry</TabsTrigger>
            <TabsTrigger value="reports" className="text-xs">Reports</TabsTrigger>
          </TabsList>

          <div className="flex items-center gap-3 pr-1 text-xs text-muted-foreground">
            <span>Today: <strong className="text-foreground">{formatDuration(todayStats.totalSeconds)}</strong></span>
            {todayStats.billableSeconds > 0 && (
              <span>Billable: <strong className="text-green-500">{formatDuration(todayStats.billableSeconds)}</strong></span>
            )}
            <span>{todayStats.count} entries</span>
          </div>
        </div>

        {/* ── Timer Tab ──────────────────────────────────────────────── */}
        <TabsContent value="timer" className="data-[state=active]:flex min-h-0 flex-1 flex-col gap-4 overflow-hidden p-4">
          <section className="rounded-lg border border-border bg-card px-4 py-3">
            <p className="mb-1 text-[11px] font-medium uppercase tracking-widest text-muted-foreground">
              Active Window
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
                      : 'min-w-[80px] bg-green-600 text-white hover:bg-green-700'
                  }
                >
                  {isTracking ? (
                    <span className="flex items-center gap-1.5">
                      <svg className="h-4 w-4" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="1" /></svg>
                      Stop
                    </span>
                  ) : (
                    <span className="flex items-center gap-1.5">
                      <svg className="h-4 w-4" viewBox="0 0 24 24" fill="currentColor"><polygon points="5,3 19,12 5,21" /></svg>
                      Start
                    </span>
                  )}
                </Button>
              </div>
            </div>

            {isTracking && (
              <p className="mt-2 truncate text-xs text-muted-foreground">
                Tracking: {running?.title}
              </p>
            )}
          </section>

          <section className="flex min-h-0 flex-1 flex-col gap-2">
            <div className="flex items-center justify-between">
              <p className="text-xs font-medium uppercase tracking-widest text-muted-foreground">
                Recent Time Logs
              </p>
            </div>

            {logs.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">
                No time logs yet — start tracking above or add a manual entry
              </p>
            ) : (
                            <VirtualList
                items={logs}
                rowHeight={editingId ? 132 : 64}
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

        <TabsContent value="reports" className="data-[state=active]:flex flex-1 flex-col overflow-auto p-4">
          <TimeTrackerReports toolInstanceId={toolInstanceId} />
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

  if (isEditing) {
    return (
      <div className="rounded-lg border-2 border-primary/30 bg-card p-3">
        <div className="flex flex-col gap-2">
          <input
            type="text"
            value={desc}
            onChange={(e) => setDesc(e.target.value)}
            placeholder="Description"
            className="rounded border border-border bg-background px-2 py-1.5 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
          />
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
              Billable
            </label>
          </div>
          <div className="flex items-center gap-2 justify-end">
            <Button variant="ghost" size="sm" onClick={onCancelEdit} className="h-7 text-xs">
              Cancel
            </Button>
            <Button
              size="sm"
              className="h-7 text-xs"
              onClick={() =>
                void onUpdate(log.id, log.aspectId, {
                  description: desc.trim(),
                  billable,
                })
              }
            >
              Save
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
        title={payload.billable ? 'Billable' : 'Non-billable'}
      />

      <div
        className="flex flex-1 cursor-pointer flex-col gap-0.5 overflow-hidden"
        onClick={onOpen}
      >
        <div className="flex items-center gap-2">
          <p className="truncate font-medium text-foreground">{payload.description}</p>
          {payload.manual && (
            <Badge variant="outline" className="h-4 text-[10px] px-1">Manual</Badge>
          )}
          {payload.billable && (
            <Badge variant="secondary" className="h-4 text-[10px] px-1 bg-green-500/10 text-green-500">$</Badge>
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
            : 'in progress'}
        </p>
        <p className="text-[11px] text-muted-foreground">
          {formatDate(payload.start)} {formatTime(payload.start)}
          {payload.end ? ` → ${formatTime(payload.end)}` : ''}
        </p>
      </div>

      <div className="flex shrink-0 items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
        <TooltipProvider delayDuration={300}>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                onClick={onEdit}
                className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                  <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
                  <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
                </svg>
              </button>
            </TooltipTrigger>
            <TooltipContent side="top"><p>Edit</p></TooltipContent>
          </Tooltip>
        </TooltipProvider>

        <TooltipProvider delayDuration={300}>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                onClick={() => void onDelete(log.id)}
                className="rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
              >
                <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                  <polyline points="3 6 5 6 21 6" />
                  <path d="M19 6l-2 14a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2L5 6" />
                  <path d="M10 11v6" />
                  <path d="M14 11v6" />
                </svg>
              </button>
            </TooltipTrigger>
            <TooltipContent side="top"><p>Delete</p></TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </div>
    </div>
    </EntityRowContextMenu>
  );
}
