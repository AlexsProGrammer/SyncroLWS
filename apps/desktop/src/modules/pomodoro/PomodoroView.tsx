/**
 * PomodoroView — shows and controls the timer of `pomodoroStore`, which logs
 * each completed phase and keeps running while this view is closed.
 */
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { eventBus } from '@/core/events';
import { listByAspect } from '@/core/entityStore';
import { useEntityEvents } from '@/ui/hooks/useEntityEvents';
import { useEntityList } from '@/ui/hooks/useEntityList';
import { isTaskDone } from '@/core/tasks';
import { elapsedSeconds, phaseLabel, phaseSeconds, usePomodoroStore, type Phase } from '@/store/pomodoroStore';
import { localDateKey } from '@/lib/date';
import { useNow } from '@/lib/useNow';
import { Button } from '@/ui/components/button';
import { Input } from '@/ui/components/input';
import { Badge } from '@/ui/components/badge';
import { ToolToolbar } from '@/ui/components/ToolToolbar';
import { reportError } from '@/core/feedback';
import { t } from '@/i18n';
import { WebviewWindow } from '@tauri-apps/api/webviewWindow';
import { listen } from '@tauri-apps/api/event';
import type { PomodoroAspectData } from '@syncrohws/shared-types';

// ── Helpers ───────────────────────────────────────────────────────────────────

function phaseColor(phase: Phase): string {
  switch (phase) {
    case 'focus': return 'hsl(var(--primary))';
    case 'short_break': return '#22c55e';
    case 'long_break': return '#3b82f6';
    case 'idle': return 'hsl(var(--muted-foreground))';
  }
}

function formatTimer(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

// ── CircularTimer ─────────────────────────────────────────────────────────────

function CircularTimer({
  remaining, total, phase,
}: { remaining: number; total: number; phase: Phase }): React.ReactElement {
  const radius = 90;
  const circumference = 2 * Math.PI * radius;
  const progress = total > 0 ? remaining / total : 0;
  const offset = circumference * (1 - progress);

  return (
    <div className="relative mx-auto flex h-60 w-60 items-center justify-center">
      <svg className="-rotate-90" width="240" height="240" viewBox="0 0 240 240">
        <circle cx="120" cy="120" r={radius} fill="none" stroke="hsl(var(--muted))" strokeWidth="8" />
        <circle
          cx="120" cy="120" r={radius} fill="none"
          stroke={phaseColor(phase)} strokeWidth="8" strokeLinecap="round"
          strokeDasharray={circumference} strokeDashoffset={offset}
          style={{ transition: 'stroke-dashoffset 0.5s linear' }}
        />
      </svg>
      <div className="absolute flex flex-col items-center">
        <span className="text-4xl font-bold tabular-nums text-foreground">{formatTimer(remaining)}</span>
        <span className="mt-1 text-xs font-medium uppercase tracking-wider" style={{ color: phaseColor(phase) }}>
          {phaseLabel(phase)}
        </span>
      </div>
    </div>
  );
}

// ── Main component ────────────────────────────────────────────────────────────

export function PomodoroView({ toolInstanceId }: { toolInstanceId?: string }): React.ReactElement {
  const { config, phase, startedAt, pausedAt, next, totalSeconds, interval: currentInterval, label, taskId } = usePomodoroStore();
  const { setConfig, setLabel, setTask, start, stop, skip, pause, resume } = usePomodoroStore.getState();
  const [completedToday, setCompletedToday] = useState(0);
  const [showConfig, setShowConfig] = useState(false);
  const [pipActive, setPipActive] = useState(false);
  const pipWindowRef = useRef<WebviewWindow | null>(null);

  const tasks = useEntityList({ type: 'task' }).items.filter((task) => task.core.id === taskId || !isTaskDone(task.aspect.data));
  const now = useNow(phase !== 'idle' && !pausedAt, 500);
  const remaining =
    phase === 'idle' || !startedAt
      ? phaseSeconds(next ?? 'focus', config)
      : Math.max(0, totalSeconds - elapsedSeconds({ startedAt, pausedAt }, pausedAt ? undefined : now));

  // ── Load today's completed focus sessions ─────────────────────────────────

  const loadTodayCount = useCallback(async () => {
    try {
      const items = await listByAspect('pomodoro_session', { tool_instance_id: toolInstanceId ?? null });
      const today = localDateKey();
      const count = items.filter((i) => {
        const d = i.aspect.data as Partial<PomodoroAspectData>;
        return d.phase === 'focus' && !!d.started_at && localDateKey(new Date(d.started_at)) === today;
      }).length;
      setCompletedToday(count);
    } catch {
      /* ignore */
    }
  }, [toolInstanceId]);

  useEffect(() => {
    void loadTodayCount();
  }, [loadTodayCount]);
  useEntityEvents(loadTodayCount, { aspectType: 'pomodoro_session' });

  // ── Picture-in-Picture via Tauri WebviewWindow ─────────────────────────────
  const getPipData = useCallback(() => {
    const progress = totalSeconds > 0 ? remaining / totalSeconds : 0;
    const circumference = 2 * Math.PI * 50;
    const offset = circumference * (1 - progress);
    const bg = phase === 'focus' ? '#1a1a2e' : phase === 'idle' ? '#1a1a2e' : '#1a2e1a';
    const color = phase === 'focus' ? '#6366f1' : phase === 'short_break' ? '#22c55e' : phase === 'long_break' ? '#3b82f6' : '#888';
    return { bg, color, offset, time: formatTimer(remaining), label: phaseLabel(phase) };
  }, [remaining, totalSeconds, phase]);

  useEffect(() => {
    if (!pipActive || !pipWindowRef.current) return;
    pipWindowRef.current.emitTo('pomodoro-pip', 'pip-update', getPipData()).catch(() => {});
  }, [pipActive, getPipData]);

  const openPip = useCallback(async () => {
    if (pipWindowRef.current) {
      try { await pipWindowRef.current.setFocus(); return; }
      catch { pipWindowRef.current = null; }
    }
    try {
      // Load the PiP window at the main app origin with ?pip=pomodoro so the
      // child window gets the full Tauri IPC bridge. data: URLs are blocked by
      // Tauri's CSP (default-src 'self') and open silently without any JS error.
      const pipUrl = `${window.location.origin}/?pip=pomodoro`;
      const pip = new WebviewWindow('pomodoro-pip', {
        title: t('Pomodoro Timer'),
        width: 220, height: 240,
        resizable: false, alwaysOnTop: true, decorations: true,
        center: false, x: 100, y: 100,
        url: pipUrl,
      });
      pip.once('tauri://created', () => {
        setTimeout(() => {
          pip.emitTo('pomodoro-pip', 'pip-update', getPipData()).catch(() => {});
        }, 300);
      });
      pip.once('tauri://destroyed', () => {
        pipWindowRef.current = null;
        setPipActive(false);
      });
      pipWindowRef.current = pip;
      setPipActive(true);
    } catch (err) {
      reportError(t("The small timer window couldn't be opened."), err);
    }
  }, [getPipData]);

  const closePip = useCallback(async () => {
    if (pipWindowRef.current) {
      try { await pipWindowRef.current.destroy(); } catch { /* already closed */ }
      pipWindowRef.current = null;
    }
    setPipActive(false);
  }, []);

  useEffect(() => () => {
    if (pipWindowRef.current) {
      pipWindowRef.current.destroy().catch(() => {});
      pipWindowRef.current = null;
    }
  }, []);

  // ── Action handlers ───────────────────────────────────────────────────────

  const handleStart = (): void => void start(next ?? 'focus', toolInstanceId ?? null);
  const handleStop = (): void => void stop();
  const handleSkip = (): void => void skip();

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
    <ToolToolbar
      instances={{ toolId: 'pomodoro', instanceId: toolInstanceId }}
      menu={[
        { label: showConfig ? t('Hide timer settings') : t('Timer settings'), onSelect: () => setShowConfig(!showConfig) },
        { label: pipActive ? t('Close the small window') : t('Show in a small window'), onSelect: () => void (pipActive ? closePip() : openPip()) },
      ]}
      primaryAction={{
        label: next && next !== 'focus' ? t('Start {{phase}}', { phase: phaseLabel(next) }) : t('Start focus'),
        onClick: handleStart,
        disabled: phase !== 'idle',
      }}
    />
    <div className="flex flex-1 flex-col items-center overflow-auto p-6">
      <div className="mb-6 flex items-center gap-3">
        <Badge variant="outline">
          {t('Session {{current}}/{{total}}', { current: currentInterval, total: config.intervalsBeforeLong })}
        </Badge>
        <Badge variant="secondary">
          {t('{{count}} focus sessions today', { count: completedToday })}
        </Badge>
      </div>

      <CircularTimer remaining={remaining} total={phase === 'idle' ? remaining : totalSeconds} phase={phase} />

      <div className="mt-4 w-72">
        <Input
          placeholder={t('What are you focusing on?')}
          aria-label={t('What are you focusing on?')}
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          disabled={phase !== 'idle'}
          className="text-center text-sm"
        />
      </div>

      <select
        aria-label={t('Task')}
        className="mt-2 h-8 w-72 rounded-md border border-border bg-background px-2 text-xs"
        value={taskId ?? ''}
        onChange={(e) => setTask(e.target.value || null)}
        disabled={phase !== 'idle'}
      >
        <option value="">{t('No task')}</option>
        {tasks.map((task) => (
          <option key={task.core.id} value={task.core.id}>
            {task.core.title || t('Untitled task')}
          </option>
        ))}
      </select>

      {pausedAt && <p className="mt-4 text-sm font-medium" role="status">{t('Paused')}</p>}
      {phase === 'idle' && next && (
        <div className="mt-4 flex items-center gap-2">
          <p className="text-sm" role="status">{t('Next: {{phase}}', { phase: phaseLabel(next) })}</p>
          <Button variant="outline" size="sm" onClick={handleStop}>{t('Reset')}</Button>
        </div>
      )}

      {phase !== 'idle' && (
        <div className="mt-6 flex items-center gap-3">
          <Button size="sm" onClick={() => void (pausedAt ? resume() : pause())}>
            {pausedAt ? t('Continue') : t('Pause')}
          </Button>
          <Button variant="outline" size="sm" onClick={handleStop}>{t('Stop')}</Button>
          <Button variant="secondary" size="sm" onClick={handleSkip}>{t('Skip')}</Button>
        </div>
      )}

      {showConfig && (
        <div className="mt-6 grid w-72 grid-cols-2 gap-3 rounded-lg border border-border bg-card p-4">
          <p className="col-span-2 text-xs font-medium text-muted-foreground">{t('Timer settings')}</p>

          <div>
            <label className="mb-1 block text-xs text-muted-foreground">{t('Focus (min)')}</label>
            <Input aria-label={t('Focus (min)')} type="number" min={1} max={120}
              value={config.focusMinutes}
              onChange={(e) => {
                const v = Math.max(1, Math.min(120, Number(e.target.value) || 1));
                void setConfig({ focusMinutes: v });
              }}
              disabled={phase !== 'idle'} className="h-8 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-muted-foreground">{t('Short break')}</label>
            <Input aria-label={t('Short break')} type="number" min={1} max={30}
              value={config.shortBreakMinutes}
              onChange={(e) => {
                const v = Math.max(1, Math.min(30, Number(e.target.value) || 1));
                void setConfig({ shortBreakMinutes: v });
              }}
              disabled={phase !== 'idle'} className="h-8 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-muted-foreground">{t('Long break')}</label>
            <Input aria-label={t('Long break')} type="number" min={1} max={60}
              value={config.longBreakMinutes}
              onChange={(e) => {
                const v = Math.max(1, Math.min(60, Number(e.target.value) || 1));
                void setConfig({ longBreakMinutes: v });
              }}
              disabled={phase !== 'idle'} className="h-8 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-muted-foreground">{t('Intervals')}</label>
            <Input aria-label={t('Intervals')} type="number" min={1} max={10}
              value={config.intervalsBeforeLong}
              onChange={(e) => {
                const v = Math.max(1, Math.min(10, Number(e.target.value) || 1));
                void setConfig({ intervalsBeforeLong: v });
              }}
              disabled={phase !== 'idle'} className="h-8 text-sm"
            />
          </div>
          {([['autoStart', t('Start the next phase by itself')], ['sound', t('Sound at the end of a phase')]] as const).map(([key, text]) => (
            <label key={key} className="col-span-2 flex items-center gap-2 text-xs">
              <input type="checkbox" checked={config[key]} onChange={(e) => void setConfig({ [key]: e.target.checked })} />
              {text}
            </label>
          ))}
          <p className="col-span-2 text-xs text-muted-foreground">{t('These settings are saved on this device.')}</p>
        </div>
      )}

      <div className="mt-6 flex items-center gap-2">
        {Array.from({ length: config.intervalsBeforeLong }, (_, i) => (
          <div
            key={i}
            className="h-3 w-3 rounded-full transition-colors"
            style={{
              backgroundColor:
                i < currentInterval - 1 || (i === currentInterval - 1 && phase !== 'focus' && phase !== 'idle')
                  ? phaseColor('focus')
                  : 'hsl(var(--muted))',
              border: i === currentInterval - 1 && phase === 'focus' ? `2px solid ${phaseColor('focus')}` : 'none',
            }}
          />
        ))}
      </div>
    </div>
    </div>
  );
}

// ── PiP window component ──────────────────────────────────────────────────────
// Rendered by main.tsx when the window URL contains ?pip=pomodoro.
// Receives live timer state via Tauri 'pip-update' events emitted from the
// main PomodoroView (see the useEffect that calls pipWindowRef.current.emitTo).

interface PipState {
  bg: string;
  color: string;
  offset: number;
  time: string;
  label: string;
}

const PIP_INITIAL: PipState = {
  bg: '#1a1a2e',
  color: '#6366f1',
  offset: 0,
  time: '00:00',
  label: t('Ready'),
};

export function PomodoroPip(): React.ReactElement {
  const [state, setState] = useState<PipState>(PIP_INITIAL);
  const circumference = 2 * Math.PI * 50; // r=50 → C≈314.16

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void listen<PipState>('pip-update', (e) => {
      setState(e.payload);
    }).then((fn) => { unlisten = fn; });
    return () => { unlisten?.(); };
  }, []);

  return (
    <div
      style={{
        background: state.bg,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        height: '100vh',
        margin: 0,
        overflow: 'hidden',
        fontFamily: 'system-ui, sans-serif',
        userSelect: 'none',
      }}
    >
      <div style={{ position: 'relative', display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
        <svg width="140" height="140" viewBox="0 0 140 140" style={{ transform: 'rotate(-90deg)' }}>
          <circle cx="70" cy="70" r="50" fill="none" stroke="#333" strokeWidth="6" />
          <circle
            cx="70" cy="70" r="50" fill="none"
            stroke={state.color} strokeWidth="6" strokeLinecap="round"
            strokeDasharray={String(circumference)}
            strokeDashoffset={String(state.offset)}
            style={{ transition: 'stroke-dashoffset 0.5s linear' }}
          />
        </svg>
        <div
          style={{
            position: 'absolute',
            top: '50%',
            left: '50%',
            transform: 'translate(-50%, -50%)',
            color: '#fff',
            textAlign: 'center',
          }}
        >
          <div style={{ fontSize: '28px', fontWeight: 'bold', fontVariantNumeric: 'tabular-nums' }}>
            {state.time}
          </div>
          <div style={{ fontSize: '12px', textTransform: 'uppercase', letterSpacing: '1px', marginTop: '2px', color: state.color }}>
            {state.label}
          </div>
        </div>
      </div>
    </div>
  );
}
