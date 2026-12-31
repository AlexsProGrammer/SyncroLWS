/**
 * The pomodoro timer. It keeps running while the tool is closed or the app is
 * off: only the start of the phase is stored, the rest is calculated from it.
 */
import { reportError } from '@/core/feedback';
import { t } from '@/i18n';
import { create } from 'zustand';
import { getCurrentProfileId, getCurrentWorkspaceId, getProfileSetting, openWorkspaceDB, setProfileSetting } from '@/core/db';
import { addRelation, createEntity, getEntity } from '@/core/entityStore';
import { getProjectOf, projectRate } from '@/core/projects';
import type { WorkspaceHandle } from '@/core/db';
import { resolveToolInstance } from '@/core/toolInstances';
import { eventBus } from '@/core/events';
import { startOfLocalDay } from '@/lib/date';
import { parseTimeLogDescription } from '@/core/time/logParser';
import type { PomodoroAspectData, TimeLogAspectData } from '@syncrohws/shared-types';

const SETTING = 'pomodoro';
/** A phase that ended longer ago than this is logged, but starts no next one. */
const MAX_LATE_MS = 5 * 60_000;
/** A stopped session shorter than this is not worth a log. */
const MIN_PARTIAL_SECONDS = 60;

export type Phase = 'focus' | 'short_break' | 'long_break' | 'idle';

export interface PomodoroConfig {
  focusMinutes: number;
  shortBreakMinutes: number;
  longBreakMinutes: number;
  intervalsBeforeLong: number;
  /** The next phase starts by itself when one ends. */
  autoStart: boolean;
  sound: boolean;
}

export function phaseLabel(phase: Phase): string {
  return { focus: t('Focus'), short_break: t('Short break'), long_break: t('Long break'), idle: t('Ready') }[phase];
}

export function phaseSeconds(phase: Phase, config: PomodoroConfig): number {
  const minutes =
    phase === 'short_break'
      ? config.shortBreakMinutes
      : phase === 'long_break'
        ? config.longBreakMinutes
        : config.focusMinutes;
  return minutes * 60;
}

interface Saved {
  config: PomodoroConfig;
  phase: Phase;
  startedAt: string | null;
  totalSeconds: number;
  interval: number;
  label: string;
  /** The task that focus time counts for. */
  taskId: string | null;
  /** Where the running phase belongs. */
  workspaceId: string | null;
  toolInstanceId: string | null;
  /** Set while the running phase is paused. */
  pausedAt: string | null;
  /** The phase that waits to be started, if it does not start by itself. */
  next: Phase | null;
}

const INITIAL: Saved = {
  config: { focusMinutes: 25, shortBreakMinutes: 5, longBreakMinutes: 15, intervalsBeforeLong: 4, autoStart: true, sound: true },
  phase: 'idle',
  startedAt: null,
  totalSeconds: 25 * 60,
  interval: 1,
  label: '',
  taskId: null,
  workspaceId: null,
  toolInstanceId: null,
  pausedAt: null,
  next: null,
};

/** How many seconds of the running phase have passed; pauses do not count. */
export function elapsedSeconds(state: { startedAt: string | null; pausedAt: string | null }, now = Date.now()): number {
  if (!state.startedAt) return 0;
  const until = state.pausedAt ? new Date(state.pausedAt).getTime() : now;
  return Math.max(0, Math.floor((until - new Date(state.startedAt).getTime()) / 1000));
}

interface PomodoroState extends Saved {
  load: () => Promise<void>;
  setConfig: (patch: Partial<PomodoroConfig>) => Promise<void>;
  setLabel: (label: string) => void;
  setTask: (taskId: string | null) => void;
  start: (phase: Phase, toolInstanceId?: string | null) => Promise<void>;
  stop: () => Promise<void>;
  skip: () => Promise<void>;
  pause: () => Promise<void>;
  resume: () => Promise<void>;
  /** Log the phase if its time is up. Called every second while one runs. */
  tick: () => Promise<void>;
}

let ticker: ReturnType<typeof setInterval> | null = null;
let completing = false;
/** Whose timer is in the store: after a profile switch it must not write. */
let profileId: string | null = null;

async function save(patch: Partial<Saved>): Promise<void> {
  usePomodoroStore.setState(patch);
  const s = usePomodoroStore.getState();
  const saved: Saved = {
    config: s.config,
    phase: s.phase,
    startedAt: s.startedAt,
    totalSeconds: s.totalSeconds,
    interval: s.interval,
    label: s.label,
    taskId: s.taskId,
    workspaceId: s.workspaceId,
    toolInstanceId: s.toolInstanceId,
    pausedAt: s.pausedAt,
    next: s.next,
  };
  keepTicking();
  await setProfileSetting(SETTING, JSON.stringify(saved));
}

function keepTicking(): void {
  const { phase, pausedAt } = usePomodoroStore.getState();
  const running = phase !== 'idle' && !pausedAt;
  if (running && !ticker) {
    ticker = setInterval(() => void usePomodoroStore.getState().tick(), 1000);
  } else if (!running && ticker) {
    clearInterval(ticker);
    ticker = null;
  }
}

/** The focus time as a log of the time tracker, on the chosen task. */
async function logFocus(ws: WorkspaceHandle, endedAt: Date, seconds: number): Promise<string> {
  const s = usePomodoroStore.getState();
  const task = s.taskId ? await getEntity(s.taskId, ws) : null;
  const projectId = task ? await getProjectOf(task.core.id, ws) : null;
  const project = projectId ? await getEntity(projectId, ws) : null;
  const title = s.label || task?.core.title || t('Focus session');
  const log: TimeLogAspectData = {
    start: s.startedAt!,
    end: endedAt.toISOString(),
    duration_seconds: seconds,
    window_title: '',
    billable: false,
    hourly_rate_cents: await projectRate(projectId, ws),
    project: project?.core.title ?? '',
    manual: false,
  };
  // The log belongs to the time tracker, or no list would show it.
  const tracker = await resolveToolInstance('time-tracker', null, ws);
  const { core } = await createEntity(
    {
      core: { title, tags: ['pomodoro', ...parseTimeLogDescription(title).tags], parent_id: projectId },
      aspects: [{ aspect_type: 'time_log', data: log, tool_instance_id: tracker }],
    },
    ws,
  );
  if (task) await addRelation(core.id, task.core.id, 'reference', { source: 'timer' }, ws);
  return core.id;
}

/** Save what was worked of a focus phase that is being ended early. */
async function savePartial(): Promise<void> {
  const s = usePomodoroStore.getState();
  if (s.phase !== 'focus' || !s.startedAt || !s.workspaceId || getCurrentProfileId() !== profileId) return;
  const seconds = Math.min(s.totalSeconds, elapsedSeconds(s));
  if (seconds < MIN_PARTIAL_SECONDS) return;
  try {
    const ws = await openWorkspaceDB(s.workspaceId);
    await logFocus(ws, new Date(new Date(s.startedAt).getTime() + seconds * 1000), seconds);
  } catch (err) {
    reportError(t('The finished focus time was not saved'), err);
  }
}

async function complete(endedAt: Date): Promise<void> {
  const s = usePomodoroStore.getState();
  const phase = s.phase as Exclude<Phase, 'idle'>;
  const startedAt = s.startedAt!;
  if (phase === 'focus') {
    const ws = await openWorkspaceDB(s.workspaceId!);
    const pomodoroInstance = await resolveToolInstance('pomodoro', s.toolInstanceId, ws);
    const [today] = await ws.db.select<{ n: number }[]>(
      `SELECT COUNT(*) AS n FROM entity_aspects
        WHERE aspect_type = 'pomodoro_session' AND deleted_at IS NULL
          AND json_extract(data, '$.phase') = 'focus'
          AND json_extract(data, '$.started_at') >= ?`,
      [startOfLocalDay().toISOString()],
    );
    const session: PomodoroAspectData = {
      focus_minutes: s.config.focusMinutes,
      short_break_minutes: s.config.shortBreakMinutes,
      long_break_minutes: s.config.longBreakMinutes,
      intervals_before_long: s.config.intervalsBeforeLong,
      current_interval: s.interval,
      phase,
      started_at: startedAt,
      completed_sessions: (today?.n ?? 0) + (phase === 'focus' ? 1 : 0),
    };
    const created = await createEntity(
      {
        core: { title: s.label || t('{{phase}} session', { phase: phaseLabel(phase) }), tags: ['pomodoro'] },
        aspects: [{ aspect_type: 'pomodoro_session', data: session, tool_instance_id: pomodoroInstance }],
      },
      ws,
    );
    const logId = await logFocus(ws, endedAt, s.totalSeconds);
    await addRelation(created.core.id, logId, 'reference', { source: 'pomodoro' }, ws);
  }
  eventBus.emit('pomodoro:completed', { phase, label: s.label });

  const long = s.interval >= s.config.intervalsBeforeLong;
  const interval = phase === 'focus' ? (long ? 1 : s.interval + 1) : s.interval;
  const next: Phase = phase !== 'focus' ? 'focus' : long ? 'long_break' : 'short_break';
  const late = Date.now() - endedAt.getTime() > MAX_LATE_MS;
  const wait = late || !s.config.autoStart;
  await save({
    interval,
    pausedAt: null,
    ...(wait
      ? { phase: 'idle' as const, next, startedAt: null, totalSeconds: phaseSeconds(next, s.config) }
      : { phase: next, next: null, startedAt: new Date().toISOString(), totalSeconds: phaseSeconds(next, s.config) }),
  });
}

export const usePomodoroStore = create<PomodoroState>((_set, get) => ({
  ...INITIAL,

  load: async () => {
    profileId = getCurrentProfileId();
    const raw = await getProfileSetting(SETTING);
    const saved = raw ? (JSON.parse(raw) as Partial<Saved>) : {};
    usePomodoroStore.setState({ ...INITIAL, ...saved, config: { ...INITIAL.config, ...saved.config } });
    keepTicking();
    await get().tick();
  },

  setConfig: async (patch) => {
    const config = { ...get().config, ...patch };
    await save({
      config,
      ...(get().phase === 'idle' ? { totalSeconds: phaseSeconds(get().next ?? 'focus', config) } : {}),
    });
  },

  setLabel: (label) => void save({ label }),
  setTask: (taskId) => void save({ taskId }),

  start: async (phase, toolInstanceId) => {
    const { config } = get();
    if (phase === 'idle') return get().stop();
    await savePartial();
    eventBus.emit('pomodoro:started', { phase, label: get().label });
    profileId = getCurrentProfileId();
    await save({
      phase,
      next: null,
      pausedAt: null,
      startedAt: new Date().toISOString(),
      totalSeconds: phaseSeconds(phase, config),
      workspaceId: getCurrentWorkspaceId(),
      ...(toolInstanceId !== undefined ? { toolInstanceId } : {}),
    });
  },

  stop: async () => {
    await savePartial();
    eventBus.emit('pomodoro:stopped', undefined as unknown as void);
    await save({ phase: 'idle', next: null, pausedAt: null, startedAt: null, interval: 1, totalSeconds: get().config.focusMinutes * 60 });
  },

  skip: async () => {
    const { phase, interval, config } = get();
    const next: Phase =
      phase !== 'focus' ? 'focus' : interval >= config.intervalsBeforeLong ? 'long_break' : 'short_break';
    await get().start(next);
  },

  pause: async () => {
    const { phase, pausedAt } = get();
    if (phase !== 'idle' && !pausedAt) await save({ pausedAt: new Date().toISOString() });
  },

  resume: async () => {
    const { pausedAt, startedAt } = get();
    if (!pausedAt || !startedAt) return;
    // The start moves by the length of the pause.
    const shifted = new Date(new Date(startedAt).getTime() + (Date.now() - new Date(pausedAt).getTime()));
    await save({ startedAt: shifted.toISOString(), pausedAt: null });
  },

  tick: async () => {
    const { phase, startedAt, totalSeconds, workspaceId, pausedAt } = get();
    if (completing || phase === 'idle' || pausedAt || !startedAt || !workspaceId) return;
    if (getCurrentProfileId() !== profileId) return;
    const endedAt = new Date(new Date(startedAt).getTime() + totalSeconds * 1000);
    if (Date.now() < endedAt.getTime()) return;
    completing = true;
    try {
      await complete(endedAt);
    } catch (err) {
      reportError(t('The timer state was not saved'), err);
    } finally {
      completing = false;
    }
  },
}));

eventBus.on('workspace:switched', () => {
  void usePomodoroStore.getState().load().catch((err) => console.warn('[pomodoro] load failed:', err));
});
