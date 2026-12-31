/**
 * The running timer. It is a `time_log` with `end = null`, so it is saved and
 * synced like any entry; this store only finds it again. There is one per
 * profile: its workspace is remembered, so that it can be stopped from anywhere.
 */
import { t } from '@/i18n';
import { create } from 'zustand';
import {
  getCurrentWorkspaceId,
  getProfileSetting,
  openWorkspaceDB,
  setProfileSetting,
  type WorkspaceHandle,
} from '@/core/db';
import {
  addAspect,
  addRelation,
  createEntity,
  getEntity,
  listOpenTimeLogs,
  removeAspect,
  softDeleteEntity,
  updateAspect,
  updateCore,
  type AspectWithCore,
} from '@/core/entityStore';
import { findProjectByName, getProjectOf, projectRate, setProject } from '@/core/projects';
import { resolveToolInstance } from '@/core/toolInstances';
import { eventBus } from '@/core/events';
import { parseTimeLogDescription } from '@/core/time/logParser';
import { loadKeywords } from '@/core/time/keywords';
import type { EntityAspect, TimeLogAspectData } from '@syncrohws/shared-types';

const SETTING = 'running_timer';

export interface RunningTimer {
  workspaceId: string;
  entityId: string;
  aspectId: string;
  title: string;
  start: string;
}

export interface StartTimer {
  title?: string;
  /** The project of the log. Otherwise that of the source, or `[Name]` in the title. */
  projectId?: string;
  /** The entry that is worked on. */
  sourceId?: string;
  toolInstanceId?: string | null;
  windowTitle?: string;
}

interface TimerState {
  running: RunningTimer | null;
  /** Other open logs of this workspace. The user sets their end or deletes them. */
  stale: AspectWithCore[];
  load: () => Promise<void>;
  start: (input: StartTimer) => Promise<EntityAspect>;
  stop: () => Promise<void>;
  discard: () => Promise<void>;
}

/** One operation at a time: two clicks must not leave two timers running. */
let queue: Promise<unknown> = Promise.resolve();
function inOrder<T>(task: () => Promise<T>): Promise<T> {
  const next = queue.then(task);
  queue = next.catch(() => undefined);
  return next;
}

/** Open logs that were once offered for cleanup never start running by themselves. */
const offered = new Set<string>();

async function remember(timer: RunningTimer | null): Promise<void> {
  await setProfileSetting(SETTING, timer ? JSON.stringify(timer) : '');
}

/** The remembered timer, if its log is still open. */
async function stored(): Promise<RunningTimer | null> {
  const raw = await getProfileSetting(SETTING);
  if (!raw) return null;
  const timer = JSON.parse(raw) as RunningTimer;
  const ws = await openWorkspaceDB(timer.workspaceId);
  const entity = await getEntity(timer.entityId, ws);
  const aspect = entity?.aspects.find((a) => a.id === timer.aspectId);
  const data = aspect?.data as Partial<TimeLogAspectData> | undefined;
  if (!entity || !data?.start || data.end) {
    await remember(null);
    return null;
  }
  return { ...timer, title: entity.core.title, start: data.start };
}

async function loadNow(): Promise<void> {
  let running = await stored();
  const workspaceId = getCurrentWorkspaceId();
  let stale: AspectWithCore[] = [];
  if (workspaceId) {
    stale = (await listOpenTimeLogs()).filter((l) => l.aspect.id !== running?.aspectId);
    const only = stale.length === 1 ? stale[0]! : null;
    if (!running && only && !offered.has(only.aspect.id)) {
      running = {
        workspaceId,
        entityId: only.core.id,
        aspectId: only.aspect.id,
        title: only.core.title,
        start: (only.aspect.data as TimeLogAspectData).start,
      };
      await remember(running);
      stale = [];
    }
    for (const log of stale) offered.add(log.aspect.id);
  }
  useTimerStore.setState({ running, stale });
}

/** End the log at `end`. Also used for old open logs. */
export async function finishTimeLog(
  ws: WorkspaceHandle | undefined,
  aspectId: string,
  start: string,
  end: Date,
): Promise<void> {
  const duration = Math.max(0, Math.floor((end.getTime() - new Date(start).getTime()) / 1000));
  await updateAspect(aspectId, { data: { end: end.toISOString(), duration_seconds: duration } }, ws);
}

/** Delete an open log. An entry that is more than a time log stays. */
export async function discardTimeLog(
  ws: WorkspaceHandle | undefined,
  entityId: string,
  aspectId: string,
): Promise<void> {
  const entity = await getEntity(entityId, ws);
  if (entity?.aspects.some((a) => a.id !== aspectId)) await removeAspect(aspectId, ws);
  else await softDeleteEntity(entityId, ws);
}

async function stopNow(): Promise<void> {
  const running = await stored();
  if (running) {
    const ws = await openWorkspaceDB(running.workspaceId);
    await finishTimeLog(ws, running.aspectId, running.start, new Date());
    await remember(null);
    eventBus.emit('tracker:stop', { time_log_id: running.entityId });
  }
  useTimerStore.setState({ running: null });
}

async function startNow(input: StartTimer): Promise<EntityAspect> {
  await stopNow();
  const workspaceId = getCurrentWorkspaceId();
  if (!workspaceId) throw new Error(t('Open a workspace to track time.'));

  const source = input.sourceId ? await getEntity(input.sourceId) : null;
  const raw = input.title?.trim() || source?.core.title || (input.windowTitle ? `Working on: ${input.windowTitle}` : t('Time log'));
  await loadKeywords();
  const parsed = parseTimeLogDescription(raw);
  const toolInstanceId = await resolveToolInstance('time-tracker', input.toolInstanceId);
  const has = (type: string) => !!source?.aspects.some((a) => a.aspect_type === type);
  const projectId =
    input.projectId ??
    (source ? (has('project') ? source.core.id : await getProjectOf(source.core.id)) : null) ??
    (await findProjectByName(parsed.project))?.id ??
    null;
  const project = projectId ? await getEntity(projectId) : null;
  const now = new Date().toISOString();
  const data: TimeLogAspectData = {
    start: now,
    end: null,
    duration_seconds: null,
    window_title: input.windowTitle ?? '',
    billable: false,
    hourly_rate_cents: await projectRate(projectId),
    project: project?.core.title || parsed.project,
    manual: false,
  };
  const log = { aspect_type: 'time_log' as const, data, tool_instance_id: toolInstanceId };

  let entityId: string;
  let title: string;
  let aspect: EntityAspect;
  // Tasks, projects and events get their time as separate logs that refer to
  // them, so that they can be worked on more than once.
  if (source && !['task', 'project', 'calendar_event', 'time_log'].some(has)) {
    aspect = await addAspect(source.core.id, log);
    await updateCore(source.core.id, { tags: [...new Set([...source.core.tags, ...parsed.tags])] });
    if (project && !source.core.parent_id) await setProject(source.core.id, project.core.id);
    entityId = source.core.id;
    title = source.core.title;
  } else {
    title = parsed.cleanText || raw;
    const created = await createEntity({
      core: { title, tags: parsed.tags, parent_id: project?.core.id ?? null },
      aspects: [log],
    });
    aspect = created.aspects[0]!;
    entityId = created.core.id;
    // A project is the parent already; other sources are linked.
    if (source && source.core.id !== project?.core.id) {
      await addRelation(entityId, source.core.id, 'reference', { source: 'timer' });
    }
  }

  const running = { workspaceId, entityId, aspectId: aspect.id, title, start: now };
  await remember(running);
  useTimerStore.setState({ running });
  eventBus.emit('tracker:start', { description: title });
  return aspect;
}

export const useTimerStore = create<TimerState>(() => ({
  running: null,
  stale: [],
  load: () =>
    inOrder(loadNow).catch((err) => {
      console.warn('[timer] load failed:', err);
      useTimerStore.setState({ running: null, stale: [] });
    }),
  start: (input) => inOrder(() => startNow(input)),
  stop: () => inOrder(stopNow),
  discard: () =>
    inOrder(async () => {
      const running = await stored();
      if (running) {
        const ws = await openWorkspaceDB(running.workspaceId);
        await discardTimeLog(ws, running.entityId, running.aspectId);
        await remember(null);
      }
      useTimerStore.setState({ running: null });
    }),
}));

// ── Keeping up with the data ─────────────────────────────────────────────────

const reload = (): void => void useTimerStore.getState().load();
eventBus.on('workspace:switched', reload);
eventBus.on('sync:applied', reload);
eventBus.on('core:updated', reload);
eventBus.on('core:deleted', reload);
eventBus.on('aspect:removed', ({ aspect_type }) => {
  if (aspect_type === 'time_log') reload();
});
eventBus.on('aspect:updated', ({ aspect }) => {
  if (aspect.aspect_type === 'time_log') reload();
});
