/** The running timer in the header, or a button to start one. */
import * as React from 'react';
import { Play, Square } from 'lucide-react';
import { useTimerStore } from '@/store/timerStore';
import { getEntity, updateCore } from '@/core/entityStore';
import { openWorkspaceDB, getCurrentWorkspaceId } from '@/core/db';
import { run } from '@/core/feedback';
import { secondsSince, useNow } from '@/lib/useNow';
import { formatDuration } from '@/lib/duration';
import { useDraft } from '@/ui/hooks/useDraft';
import { t } from '@/i18n';
import { Button } from '@/ui/components/button';
import { IconButton } from '@/ui/components/IconButton';
import { Input } from '@/ui/components/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/ui/components/popover';
import { ProjectPicker, ProjectSelect } from '@/ui/components/ProjectPicker';

const failed = () => t("The timer couldn't be changed. Please try again.");

export function TimerWidget(): React.ReactElement {
  const running = useTimerStore((s) => s.running);
  const now = useNow(running !== null);
  const [open, setOpen] = React.useState(false);

  if (!running) return <StartTimer open={open} setOpen={setOpen} />;
  return (
    <div className="flex items-center gap-1 rounded-md border border-border pl-2">
      <span className="h-2 w-2 rounded-full bg-red-500 motion-safe:animate-pulse" aria-hidden />
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button type="button" className="flex h-8 items-center gap-2 text-sm" aria-label={t('Timer details')} title={running.title || t('Time log')}>
            <span className="font-mono tabular-nums">{formatDuration(secondsSince(running.start, now))}</span>
            <span className="hidden max-w-[160px] truncate min-[1100px]:inline">{running.title || t('Time log')}</span>
          </button>
        </PopoverTrigger>
        <PopoverContent align="end" className="space-y-3">
          <RunningDetails entityId={running.entityId} workspaceId={running.workspaceId} title={running.title} />
        </PopoverContent>
      </Popover>
      <IconButton label={t('Stop timer')} onClick={() => void run(() => useTimerStore.getState().stop(), { error: failed() })}>
        <Square className="h-3.5 w-3.5 fill-current" aria-hidden />
      </IconButton>
    </div>
  );
}

function RunningDetails({ entityId, workspaceId, title }: { entityId: string; workspaceId: string; title: string }): React.ReactElement {
  const here = workspaceId === getCurrentWorkspaceId();
  const draft = useDraft(title, (next) =>
    void run(
      async () => {
        const ws = await openWorkspaceDB(workspaceId);
        if (here && (await getEntity(entityId, ws))) await updateCore(entityId, { title: next });
      },
      { error: failed() },
    ),
  );
  return (
    <>
      <label className="block text-xs font-medium text-muted-foreground">
        {t('Description')}
        <Input className="mt-1" value={draft.value} disabled={!here} onChange={(e) => draft.change(e.target.value)} onFocus={draft.focus} onBlur={draft.blur} />
      </label>
      {here ? (
        <ProjectPicker entityId={entityId} />
      ) : (
        <p className="text-xs text-muted-foreground">{t('This timer runs in another workspace.')}</p>
      )}
    </>
  );
}

function StartTimer({ open, setOpen }: { open: boolean; setOpen: (open: boolean) => void }): React.ReactElement {
  const [title, setTitle] = React.useState('');
  const [projectId, setProjectId] = React.useState<string | null>(null);
  const start = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    const started = await run(
      () => useTimerStore.getState().start({ title, projectId: projectId ?? undefined }),
      { error: failed() },
    );
    if (!started) return;
    setTitle('');
    setOpen(false);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="sm" className="h-8 gap-1" aria-label={t('Start timer')} title={t('Start timer')}>
          <Play className="h-4 w-4" aria-hidden />
          <span className="hidden min-[1100px]:inline">{t('Start')}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end">
        <form onSubmit={(e) => void start(e)} className="space-y-3">
          <Input autoFocus aria-label={t('Description')} placeholder={t('What are you working on?')} value={title} onChange={(e) => setTitle(e.target.value)} />
          <ProjectSelect value={projectId} onChange={setProjectId} />
          <Button type="submit" size="sm" className="w-full">
            {t('Start timer')}
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  );
}
