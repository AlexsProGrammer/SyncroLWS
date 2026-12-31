/**
 * Confirmation for "Reset Data" and "Remove Tool". Says how many entries are
 * affected, and lets a removal move them to another board instead.
 */
import { t } from '@/i18n';
import * as React from 'react';
import { Button } from './button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from './dialog';
import { getToolInstanceUsage, type ToolInstanceUsage } from '@/core/entityStore';
import { aspectLabel } from '@/i18n/labels';

/** "42 tasks", in the language of the app. */
function counted(type: string, count: number): string {
  switch (type) {
    case 'note':
      return t('{{count}} notes', { count });
    case 'task':
      return t('{{count}} tasks', { count });
    case 'calendar_event':
      return t('{{count}} calendar events', { count });
    case 'time_log':
      return t('{{count}} time entries', { count });
    case 'habit':
      return t('{{count}} habits', { count });
    case 'bookmark':
      return t('{{count}} bookmarks', { count });
    case 'file_attachment':
      return t('{{count}} files', { count });
    case 'canvas_document':
      return t('{{count}} drawings', { count });
    case 'pomodoro_session':
      return t('{{count}} Pomodoro sessions', { count });
    default:
      return t('{{count}} entries', { count });
  }
}

/** For example: "This deletes 42 tasks in “Sprint”. 3 of them are also …". */
export function describeDeletion(usage: ToolInstanceUsage, name: string): string {
  if (usage.total === 0) return t('There are no entries in “{{name}}”. Nothing else is deleted.', { name });

  const parts = Object.entries(usage.byType).map(([type, n]) => counted(type, n));
  const sentences = [t('This deletes {{what}} in “{{name}}”.', { what: parts.join(t(' and ')), name })];
  for (const [type, n] of Object.entries(usage.keptElsewhere)) {
    sentences.push(
      type in usage.byType
        ? t('{{count}} of them are also on another board and will stay there.', { count: n })
        : t('{{count}} of them are also used as {{kind}} and will stay there.', { count: n, kind: aspectLabel(type) }),
    );
  }
  return sentences.join(' ');
}

export interface ToolDataDialogProps {
  mode: 'reset' | 'remove';
  tool: { id: string; name: string };
  /** Other instances of the same tool. */
  targets: { id: string; name: string }[];
  /** `moveTo` is null when the entries are to be deleted. */
  onConfirm: (moveTo: string | null) => void;
  onCancel: () => void;
}

export function ToolDataDialog({
  mode,
  tool,
  targets,
  onConfirm,
  onCancel,
}: ToolDataDialogProps): React.ReactElement {
  const [usage, setUsage] = React.useState<ToolInstanceUsage | null>(null);
  const [target, setTarget] = React.useState(targets[0]?.id ?? '');

  React.useEffect(() => {
    void getToolInstanceUsage(tool.id).then(setUsage);
  }, [tool.id]);

  const canMove = mode === 'remove' && !!usage?.total && targets.length > 0;
  const removeLabel = usage?.total ? 'Delete & Remove' : 'Remove';

  return (
    <Dialog open onOpenChange={(open) => !open && onCancel()}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{mode === 'reset' ? t('Reset Tool Data') : t('Remove Tool')}</DialogTitle>
        </DialogHeader>
        <div className="mt-2 space-y-3">
          <p className="text-sm text-muted-foreground">
            {usage ? describeDeletion(usage, tool.name) : t('Counting entries…')}
          </p>
          <p className="text-sm text-muted-foreground">
            {t('The tool is removed from this workspace.')}
          </p>

          {canMove && (
            <div className="space-y-2 rounded-md border border-border p-2">
              <label className="block text-xs font-medium text-muted-foreground">
                {t('Or keep the entries and move them to')}
                <select
                  value={target}
                  onChange={(e) => setTarget(e.target.value)}
                  className="mt-1 w-full rounded-md border border-input bg-background px-2 py-1 text-sm text-foreground"
                >
                  {targets.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </label>
              <Button onClick={() => onConfirm(target)} className="w-full">
                {t('Move & Remove')}
              </Button>
            </div>
          )}

          <div className="flex gap-2">
            <Button
              variant="destructive"
              disabled={!usage}
              onClick={() => onConfirm(null)}
              className="flex-1"
            >
              {mode === 'reset' ? t('Reset & Remove') : removeLabel}
            </Button>
            <Button variant="outline" onClick={onCancel} className="flex-1">
              {t('Cancel')}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
