/**
 * The running timer, stoppable from anywhere, and the question what to do with
 * old time logs that were never stopped.
 */
import * as React from 'react';
import '@/core/repairs';
import '@/store/pomodoroStore';
import { startReminders } from '@/core/reminders';
import { useWorkspaceStore } from '@/store/workspaceStore';
import { usePrefs } from '@/store/prefsStore';
import { openWorkspaceDB, getCurrentWorkspaceId } from '@/core/db';
import { discardTimeLog, finishTimeLog, useTimerStore } from '@/store/timerStore';
import { toLocalInput } from '@/lib/utils';
import { t } from '@/i18n';
import { formatDateTime } from '@/i18n/format';
import type { AspectWithCore } from '@/core/entityStore';
import type { TimeLogAspectData } from '@syncrohws/shared-types';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './dialog';
import { Button } from './button';
import { Input } from './input';

export function TimerHost(): React.ReactElement {
  const stale = useTimerStore((s) => s.stale);
  const [dismissed, setDismissed] = React.useState(false);

  React.useEffect(() => {
    void useTimerStore.getState().load();
    return startReminders(
      () => useWorkspaceStore.getState().workspaces.map((w) => w.id),
      () => usePrefs.getState().reminders,
    );
  }, []);

  return (
    <>
      <Dialog open={stale.length > 0 && !dismissed} onOpenChange={(open) => !open && setDismissed(true)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('Time logs without an end')}</DialogTitle>
            <DialogDescription>
              {t('These timers were never stopped. Enter when you finished, or delete them.')}
            </DialogDescription>
          </DialogHeader>
          <div className="flex max-h-80 flex-col gap-3 overflow-y-auto">
            {stale.map((log) => (
              <StaleRow key={log.aspect.id} log={log} />
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

function StaleRow({ log }: { log: AspectWithCore }): React.ReactElement {
  const { start } = log.aspect.data as TimeLogAspectData;
  const [end, setEnd] = React.useState('');
  const valid = end !== '' && new Date(end) > new Date(start);

  async function resolve(remove: boolean): Promise<void> {
    const workspaceId = getCurrentWorkspaceId();
    if (!workspaceId) return;
    const ws = await openWorkspaceDB(workspaceId);
    if (remove) await discardTimeLog(ws, log.core.id, log.aspect.id);
    else await finishTimeLog(ws, log.aspect.id, start, new Date(end));
    await useTimerStore.getState().load();
  }

  return (
    <div className="rounded-md border border-border p-3 text-sm">
      <p className="truncate font-medium">{log.core.title || t('Time log')}</p>
      <p className="text-xs text-muted-foreground">{t('Started {{time}}', { time: formatDateTime(start) })}</p>
      <div className="mt-2 flex items-center gap-2">
        <Input
          type="datetime-local"
          aria-label={t('End time')}
          min={toLocalInput(start)}
          value={end}
          onChange={(e) => setEnd(e.target.value)}
          className="h-8 flex-1"
        />
        <Button size="sm" disabled={!valid} onClick={() => void resolve(false)}>
          {t('Set end time')}
        </Button>
        <Button size="sm" variant="destructive" onClick={() => void resolve(true)}>
          {t('Delete')}
        </Button>
      </div>
    </div>
  );
}
