/**
 * The open conflicts of the open workspace. A button appears while there are
 * any, so that nobody is stuck without knowing why an entry does not sync.
 */
import * as React from 'react';
import { listConflicts, resolveConflict, type Choice, type Conflict } from '@/core/sync';
import { eventBus } from '@/core/events';
import { useSyncStore } from '@/store/syncStore';
import { Button } from './components/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './components/dialog';

/** Fields that tell the user nothing. */
const HIDDEN = new Set([
  'id',
  'entity_id',
  'created_at',
  'updated_at',
  'revision',
  'color',
  'icon',
  'from_entity_id',
  'to_entity_id',
  'tool_instance_id',
]);

function show(value: unknown): string {
  if (typeof value === 'string') return value;
  // A drawing as text would not help anybody.
  const elements = (value as { snapshot?: { elements?: unknown[] } } | null)?.snapshot?.elements;
  if (elements) return `Drawing with ${elements.length} elements`;
  return JSON.stringify(value, null, 2);
}

/** Only the fields in which the two versions differ. */
function differences(conflict: Conflict): string[] {
  const { local, remote } = conflict;
  if (!local || !remote) return [];
  return Object.keys({ ...local, ...remote }).filter(
    (key) => !HIDDEN.has(key) && show(local[key] ?? null) !== show(remote[key] ?? null),
  );
}

function Version({
  heading,
  row,
  fields,
}: {
  heading: string;
  row: Record<string, unknown> | null;
  fields: string[];
}): React.ReactElement {
  return (
    <div className="min-w-0 rounded-md border border-border p-2">
      <p className="mb-1 text-xs font-semibold text-muted-foreground">{heading}</p>
      {!row || row['deleted_at'] ? (
        <p className="text-sm italic text-muted-foreground">Deleted</p>
      ) : (
        (fields.length > 0 ? fields : ['title', 'data'].filter((k) => k in row)).map((key) => (
          <div key={key} className="mb-1">
            <p className="text-[10px] uppercase text-muted-foreground">{key.replace(/_/g, ' ')}</p>
            <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-words text-xs">
              {show(row[key] ?? '')}
            </pre>
          </div>
        ))
      )}
    </div>
  );
}

export function ConflictsView(): React.ReactElement | null {
  const count = useSyncStore((s) => s.conflictCount);
  const [open, setOpen] = React.useState(false);
  const [conflicts, setConflicts] = React.useState<Conflict[]>([]);
  const [busy, setBusy] = React.useState(false);

  const load = React.useCallback(async () => {
    try {
      setConflicts(await listConflicts());
    } catch (err) {
      console.error('[conflicts] load failed:', err);
    }
  }, []);

  React.useEffect(() => {
    if (!open) return;
    void load();
    eventBus.on('sync:complete', load);
    return () => eventBus.off('sync:complete', load);
  }, [open, count, load]);

  async function choose(conflict: Conflict, choice: Choice): Promise<void> {
    setBusy(true);
    try {
      await resolveConflict(conflict.kind, conflict.id, choice);
      await load();
    } catch (err) {
      console.error('[conflicts] resolve failed:', err);
      eventBus.emit('notification:show', {
        title: 'Could not resolve the conflict',
        body: err instanceof Error ? err.message : String(err),
        type: 'error',
      });
    } finally {
      setBusy(false);
    }
  }

  if (count === 0 && !open) return null;

  return (
    <>
      {count > 0 && (
        <Button
          size="sm"
          className="fixed bottom-4 left-1/2 z-40 -translate-x-1/2 bg-amber-600 text-white shadow-lg hover:bg-amber-700"
          onClick={() => setOpen(true)}
        >
          {count === 1 ? '1 sync conflict' : `${count} sync conflicts`} – Review
        </Button>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[80vh] max-w-2xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Sync conflicts</DialogTitle>
            <DialogDescription>
              These entries were changed here and on another device. Choose what to keep.
            </DialogDescription>
          </DialogHeader>
          {conflicts.length === 0 && <p className="text-sm">No conflicts left.</p>}
          {conflicts.map((conflict) => {
            const fields = differences(conflict);
            return (
              <div key={`${conflict.kind}:${conflict.id}`} className="space-y-2 border-t border-border pt-3">
                <p className="text-sm font-medium">{conflict.title}</p>
                <div className="grid grid-cols-2 gap-2">
                  <Version heading="This device" row={conflict.local} fields={fields} />
                  <Version heading="Server" row={conflict.remote} fields={fields} />
                </div>
                <div className="flex gap-2">
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => void choose(conflict, 'mine')}>
                    Keep mine
                  </Button>
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => void choose(conflict, 'theirs')}>
                    Take theirs
                  </Button>
                  {conflict.canKeepBoth && (
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => void choose(conflict, 'both')}>
                      Keep both
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </DialogContent>
      </Dialog>
    </>
  );
}
