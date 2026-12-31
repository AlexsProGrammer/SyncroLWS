/**
 * The running timer, stoppable from anywhere, and the question what to do with
 * old time logs that were never stopped.
 */
import * as React from 'react';
import '@/core/repairs';
import '@/store/pomodoroStore';
import { openWorkspaceDB, getCurrentWorkspaceId } from '@/core/db';
import { discardTimeLog, finishTimeLog, useTimerStore } from '@/store/timerStore';
import { formatDuration } from '@/modules/time-tracker/timeLog';
import { secondsSince, useNow } from '@/lib/useNow';
import { toLocalInput } from '@/lib/utils';
import type { AspectWithCore } from '@/core/entityStore';
import type { TimeLogAspectData } from '@syncrohws/shared-types';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './dialog';
import { Button } from './button';
import { Input } from './input';

export function TimerHost(): React.ReactElement {
  const running = useTimerStore((s) => s.running);
  const stale = useTimerStore((s) => s.stale);
  const [dismissed, setDismissed] = React.useState(false);
  const now = useNow(running !== null);

  React.useEffect(() => {
    void useTimerStore.getState().load();
  }, []);

  return (
    <>
      {running && (
        <div className="fixed bottom-4 right-4 z-40 flex items-center gap-3 rounded-full border border-border bg-card px-4 py-2 text-sm shadow-lg">
          <span className="max-w-[200px] truncate">{running.title || 'Time log'}</span>
          <span className="font-mono tabular-nums">{formatDuration(secondsSince(running.start, now))}</span>
          <Button size="sm" variant="destructive" className="h-7" onClick={() => void useTimerStore.getState().stop()}>
            Stop
          </Button>
        </div>
      )}
      <Dialog open={stale.length > 0 && !dismissed} onOpenChange={(open) => !open && setDismissed(true)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Time logs without an end</DialogTitle>
            <DialogDescription>
              These timers were never stopped. Enter when you finished, or delete them.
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
      <p className="truncate font-medium">{log.core.title || 'Time log'}</p>
      <p className="text-xs text-muted-foreground">Started {new Date(start).toLocaleString()}</p>
      <div className="mt-2 flex items-center gap-2">
        <Input
          type="datetime-local"
          min={toLocalInput(start)}
          value={end}
          onChange={(e) => setEnd(e.target.value)}
          className="h-8 flex-1"
        />
        <Button size="sm" disabled={!valid} onClick={() => void resolve(false)}>
          Set end time
        </Button>
        <Button size="sm" variant="destructive" onClick={() => void resolve(true)}>
          Delete
        </Button>
      </div>
    </div>
  );
}
