/**
 * The pomodoro timer. It keeps running while the tool is closed or the app is
 * off: only the start of the phase is stored, the rest is calculated from it.
 */
import { create } from 'zustand';
import { getCurrentProfileId, getCurrentWorkspaceId, getProfileSetting, openWorkspaceDB, setProfileSetting } from '@/core/db';
import { addRelation, createEntity } from '@/core/entityStore';
import { resolveToolInstance } from '@/core/toolInstances';
import { eventBus } from '@/core/events';
import { startOfLocalDay } from '@/lib/date';
import { parseTimeLogDescription } from '@/modules/time-intelligence/utils/logParser';
import type { PomodoroAspectData, TimeLogAspectData } from '@syncrohws/shared-types';

const SETTING = 'pomodoro';
/** A phase that ended longer ago than this is logged, but starts no next one. */
const MAX_LATE_MS = 5 * 60_000;

export type Phase = 'focus' | 'short_break' | 'long_break' | 'idle';

export interface PomodoroConfig {
  focusMinutes: number;
  shortBreakMinutes: number;
  longBreakMinutes: number;
  intervalsBeforeLong: number;
}

export function phaseLabel(phase: Phase): string {
  return { focus: 'Focus', short_break: 'Short Break', long_break: 'Long Break', idle: 'Ready' }[phase];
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
  /** Where the running phase belongs. */
  workspaceId: string | null;
  toolInstanceId: string | null;
}

const INITIAL: Saved = {
  config: { focusMinutes: 25, shortBreakMinutes: 5, longBreakMinutes: 15, intervalsBeforeLong: 4 },
  phase: 'idle',
  startedAt: null,
  totalSeconds: 25 * 60,
  interval: 1,
  label: '',
  workspaceId: null,
  toolInstanceId: null,
};

interface PomodoroState extends Saved {
  load: () => Promise<void>;
  setConfig: (patch: Partial<PomodoroConfig>) => Promise<void>;
  setLabel: (label: string) => void;
  start: (phase: Phase, toolInstanceId?: string | null) => Promise<void>;
  stop: () => Promise<void>;
  skip: () => Promise<void>;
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
    workspaceId: s.workspaceId,
    toolInstanceId: s.toolInstanceId,
  };
  keepTicking();
  await setProfileSetting(SETTING, JSON.stringify(saved));
}

function keepTicking(): void {
  const running = usePomodoroStore.getState().phase !== 'idle';
  if (running && !ticker) {
    ticker = setInterval(() => void usePomodoroStore.getState().tick(), 1000);
  } else if (!running && ticker) {
    clearInterval(ticker);
    ticker = null;
  }
}

async function complete(endedAt: Date): Promise<void> {
  const s = usePomodoroStore.getState();
  const phase = s.phase as Exclude<Phase, 'idle'>;
  const startedAt = s.startedAt!;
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
      core: { title: s.label || `${phaseLabel(phase)} session`, tags: ['pomodoro'] },
      aspects: [{ aspect_type: 'pomodoro_session', data: session, tool_instance_id: pomodoroInstance }],
    },
    ws,
  );

  if (phase === 'focus') {
    const log: TimeLogAspectData = {
      start: startedAt,
      end: endedAt.toISOString(),
      duration_seconds: s.totalSeconds,
      window_title: '',
      billable: false,
      hourly_rate_cents: 0,
      project: '',
      manual: false,
    };
    // The log belongs to the time tracker, or no list would show it.
    const tracker = await resolveToolInstance('time-tracker', null, ws);
    const title = s.label || 'Focus session';
    const timeLog = await createEntity(
      {
        core: { title, tags: ['pomodoro', ...parseTimeLogDescription(title).tags] },
        aspects: [{ aspect_type: 'time_log', data: log, tool_instance_id: tracker }],
      },
      ws,
    );
    await addRelation(created.core.id, timeLog.core.id, 'reference', { source: 'pomodoro' }, ws);
  }
  eventBus.emit('pomodoro:completed', { phase, label: s.label });

  const long = s.interval >= s.config.intervalsBeforeLong;
  const interval = phase === 'focus' ? (long ? 1 : s.interval + 1) : s.interval;
  const next: Phase = phase !== 'focus' ? 'focus' : long ? 'long_break' : 'short_break';
  const late = Date.now() - endedAt.getTime() > MAX_LATE_MS;
  await save({
    interval,
    ...(late
      ? { phase: 'idle' as const, startedAt: null, totalSeconds: s.config.focusMinutes * 60 }
      : { phase: next, startedAt: new Date().toISOString(), totalSeconds: phaseSeconds(next, s.config) }),
  });
}

export const usePomodoroStore = create<PomodoroState>((_set, get) => ({
  ...INITIAL,

  load: async () => {
    profileId = getCurrentProfileId();
    const raw = await getProfileSetting(SETTING);
    usePomodoroStore.setState({ ...INITIAL, ...(raw ? (JSON.parse(raw) as Saved) : {}) });
    keepTicking();
    await get().tick();
  },

  setConfig: async (patch) => {
    const config = { ...get().config, ...patch };
    await save({
      config,
      ...(get().phase === 'idle' ? { totalSeconds: config.focusMinutes * 60 } : {}),
    });
  },

  setLabel: (label) => void save({ label }),

  start: async (phase, toolInstanceId) => {
    const { config } = get();
    if (phase === 'idle') return get().stop();
    eventBus.emit('pomodoro:started', { phase, label: get().label });
    profileId = getCurrentProfileId();
    await save({
      phase,
      startedAt: new Date().toISOString(),
      totalSeconds: phaseSeconds(phase, config),
      workspaceId: getCurrentWorkspaceId(),
      ...(toolInstanceId !== undefined ? { toolInstanceId } : {}),
    });
  },

  stop: async () => {
    eventBus.emit('pomodoro:stopped', undefined as unknown as void);
    await save({ phase: 'idle', startedAt: null, interval: 1, totalSeconds: get().config.focusMinutes * 60 });
  },

  skip: async () => {
    const { phase, interval, config } = get();
    const next: Phase =
      phase !== 'focus' ? 'focus' : interval >= config.intervalsBeforeLong ? 'long_break' : 'short_break';
    await get().start(next);
  },

  tick: async () => {
    const { phase, startedAt, totalSeconds, workspaceId } = get();
    if (completing || phase === 'idle' || !startedAt || !workspaceId) return;
    if (getCurrentProfileId() !== profileId) return;
    const endedAt = new Date(new Date(startedAt).getTime() + totalSeconds * 1000);
    if (Date.now() < endedAt.getTime()) return;
    completing = true;
    try {
      await complete(endedAt);
    } catch (err) {
      console.error('[pomodoro] persist failed:', err);
    } finally {
      completing = false;
    }
  },
}));

eventBus.on('workspace:switched', () => {
  void usePomodoroStore.getState().load().catch((err) => console.warn('[pomodoro] load failed:', err));
});
