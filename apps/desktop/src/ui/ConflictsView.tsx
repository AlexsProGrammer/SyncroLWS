/**
 * The open conflicts of the open workspace. A button appears while there are
 * any, so that nobody is stuck without knowing why an entry does not sync.
 */
import * as React from 'react';
import { listConflicts, resolveConflict, type Choice, type Conflict } from '@/core/sync';
import { eventBus } from '@/core/events';
import { useSyncStore } from '@/store/syncStore';
import { reportError, run } from '@/core/feedback';
import { t } from '@/i18n';
import { useConflictsDialog } from './conflictsDialog';
import { DiffText } from './DiffText';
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
  if (elements) return t('Drawing with {{count}} elements', { count: elements.length });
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
  other,
  fields,
}: {
  heading: string;
  row: Record<string, unknown> | null;
  other: Record<string, unknown> | null;
  fields: string[];
}): React.ReactElement {
  return (
    <div className="min-w-0 rounded-md border border-border p-2">
      <p className="mb-1 text-xs font-semibold text-muted-foreground">{heading}</p>
      {!row || row['deleted_at'] ? (
        <p className="text-sm italic text-muted-foreground">{t('Deleted')}</p>
      ) : (
        (fields.length > 0 ? fields : ['title', 'data'].filter((k) => k in row)).map((key) => (
          <div key={key} className="mb-1">
            <p className="text-xs uppercase text-muted-foreground">{fieldName(key)}</p>
            <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-words text-xs">
              <DiffText text={show(row[key] ?? '')} other={show(other?.[key] ?? '')} />
            </pre>
          </div>
        ))
      )}
    </div>
  );
}

function fieldName(key: string): string {
  const names: Record<string, string> = {
    title: t('Title'),
    description: t('Description'),
    tags: t('Tags'),
    data: t('Content'),
    name: t('Name'),
    config: t('Settings'),
    deleted_at: t('Deleted'),
  };
  return names[key] ?? key.replace(/_/g, ' ');
}

export function ConflictsView(): React.ReactElement {
  const count = useSyncStore((s) => s.conflictCount);
  const open = useConflictsDialog((s) => s.open);
  const setOpen = (next: boolean): void => useConflictsDialog.setState({ open: next });
  const [conflicts, setConflicts] = React.useState<Conflict[]>([]);
  const [busy, setBusy] = React.useState(false);

  const load = React.useCallback(async () => {
    try {
      setConflicts(await listConflicts());
    } catch (err) {
      reportError(t("The conflicts couldn't be loaded. Please try again."), err);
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
    await run(
      async () => {
        await resolveConflict(conflict.kind, conflict.id, choice);
        await load();
      },
      { error: t("The conflict couldn't be resolved. Please try again.") },
    );
    setBusy(false);
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-h-[80vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t('Sync conflicts')}</DialogTitle>
          <DialogDescription>
            {t('These entries were changed here and on another device. Choose what to keep.')}
          </DialogDescription>
        </DialogHeader>
        {conflicts.length === 0 && <p className="text-sm">{t('No conflicts left.')}</p>}
        {conflicts.map((conflict) => {
          const fields = differences(conflict);
          return (
            <div key={`${conflict.kind}:${conflict.id}`} className="space-y-2 border-t border-border pt-3">
              <p className="text-sm font-medium">{conflict.title === t('Untitled') ? t(t('Untitled')) : conflict.title}</p>
              <div className="grid grid-cols-2 gap-2">
                <Version heading={t('This device')} row={conflict.local} other={conflict.remote} fields={fields} />
                <Version heading={t('Server')} row={conflict.remote} other={conflict.local} fields={fields} />
              </div>
              <div className="flex gap-2">
                <Button size="sm" variant="outline" disabled={busy} onClick={() => void choose(conflict, 'mine')}>
                  {t('Mine')}
                </Button>
                <Button size="sm" variant="outline" disabled={busy} onClick={() => void choose(conflict, 'theirs')}>
                  {t('Theirs')}
                </Button>
                {conflict.canKeepBoth && (
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => void choose(conflict, 'both')}>
                    {t('Keep both')}
                  </Button>
                )}
              </div>
            </div>
          );
        })}
      </DialogContent>
    </Dialog>
  );
}
