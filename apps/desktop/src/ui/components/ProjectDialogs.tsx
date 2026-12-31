/**
 * Two questions about projects: what to do with time logs that only name one,
 * and what happens to the entries when a project is deleted.
 */
import { t } from '@/i18n';
import { reportError } from '@/core/feedback';
import * as React from 'react';
import { runBackupNow } from '@/core/backup';
import { getCurrentWorkspaceId } from '@/core/db';
import { eventBus } from '@/core/events';
import {
  countProjectEntries,
  createProject,
  deleteProject,
  ignoreProjectName,
  linkLogs,
  unlinkedProjectNames,
  type UnlinkedName,
} from '@/core/projects';
import { assertCanMutate } from '@/core/permissions';
import { isShared } from '@/core/shareLinks';
import { useWorkspaceStore } from '@/store/workspaceStore';
import { Button } from './button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './dialog';
import { ProjectSelect } from './ProjectPicker';

/**
 * Link every log whose project exists (ignoring case), and return the names that
 * need a decision. A shared project is never linked without asking.
 */
export async function migrateLogProjects(): Promise<UnlinkedName[]> {
  try {
    assertCanMutate();
  } catch {
    return [];
  }
  const found = await unlinkedProjectNames();
  if (found.length === 0) return [];
  if (!(await runBackupNow()).ok) return [];
  const open: UnlinkedName[] = [];
  for (const entry of found) {
    if (entry.match && !(await isShared(entry.match.id))) await linkLogs(entry.entityIds, entry.match.id);
    else open.push(entry);
  }
  return open;
}

export function ProjectMigration(): React.ReactElement | null {
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const loading = useWorkspaceStore((s) => s.loading);
  const [names, setNames] = React.useState<UnlinkedName[]>([]);

  React.useEffect(() => {
    setNames([]);
    if (!workspaceId || loading || getCurrentWorkspaceId() !== workspaceId) return;
    let stale = false;
    void migrateLogProjects()
      .then((open) => !stale && setNames(open))
      .catch((err) => reportError(t('The old projects were not converted'), err));
    return () => {
      stale = true;
    };
  }, [workspaceId, loading]);

  if (names.length === 0) return null;
  const done = (name: string): void => setNames((list) => list.filter((n) => n.name !== name));

  return (
    <Dialog open onOpenChange={(open) => !open && setNames([])}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('Projects in your time logs')}</DialogTitle>
          <DialogDescription>
            {t('These logs name a project in text only. Link them to a project, or leave them.')}
          </DialogDescription>
        </DialogHeader>
        <div className="flex max-h-80 flex-col gap-3 overflow-y-auto">
          {names.map((entry) => (
            <MigrationRow key={entry.name} entry={entry} onDone={() => done(entry.name)} />
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function MigrationRow({ entry, onDone }: { entry: UnlinkedName; onDone: () => void }): React.ReactElement {
  const [chosen, setChosen] = React.useState<string | null>(entry.match?.id ?? null);
  const resolve = async (action: () => Promise<void>): Promise<void> => {
    try {
      await action();
      onDone();
    } catch (err) {
      eventBus.emit('notification:show', {
        title: t('Linking failed'),
        body: err instanceof Error ? err.message : String(err),
        type: 'error',
      });
    }
  };
  return (
    <div className="rounded-md border border-border p-3 text-sm">
      <p className="font-medium">
        {entry.name} <span className="text-xs text-muted-foreground">{t('({{count}} logs)', { count: entry.entityIds.length })}</span>
      </p>
      <div className="mt-2 flex flex-wrap items-start gap-2">
        <Button size="sm" onClick={() => void resolve(async () => linkLogs(entry.entityIds, await createProject(entry.name)))}>
          {t('Create project')}
        </Button>
        <ProjectSelect value={chosen} onChange={setChosen} />
        <Button size="sm" variant="outline" disabled={!chosen} onClick={() => void resolve(() => linkLogs(entry.entityIds, chosen!))}>
          {t('Link')}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => void resolve(() => ignoreProjectName(entry.name))}>
          {t('Leave')}
        </Button>
      </div>
    </div>
  );
}

/** Opens on `project:confirm-delete`. */
export function DeleteProjectDialog(): React.ReactElement | null {
  const [asking, setAsking] = React.useState<{ id: string; count: number } | null>(null);

  React.useEffect(() => {
    const onAsk = ({ id }: { id: string }): void => {
      void countProjectEntries(id).then((count) => setAsking({ id, count }));
    };
    eventBus.on('project:confirm-delete', onAsk);
    return () => eventBus.off('project:confirm-delete', onAsk);
  }, []);

  if (!asking) return null;
  const { id, count } = asking;
  const entries = `${count} ${count === 1 ? 'entry' : 'entries'}`;
  const run = async (withEntries: boolean): Promise<void> => {
    setAsking(null);
    try {
      await deleteProject(id, withEntries);
    } catch (err) {
      eventBus.emit('notification:show', {
        title: t('The project could not be deleted'),
        body: err instanceof Error ? err.message : String(err),
        type: 'error',
      });
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && setAsking(null)}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{t('Delete project?')}</DialogTitle>
          <DialogDescription>
            {count === 0 ? t('The project has no entries.') : t('The project has {{entries}}.', { entries })}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          {count > 0 && (
            <Button variant="outline" onClick={() => void run(false)}>
              {t('Delete project, keep {{entries}}', { entries })}
            </Button>
          )}
          <Button variant="destructive" onClick={() => void run(true)}>
            {count > 0 ? t('Delete project and {{entries}}', { entries }) : t('Delete project')}
          </Button>
          <Button variant="ghost" onClick={() => setAsking(null)}>
            {t('Cancel')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
