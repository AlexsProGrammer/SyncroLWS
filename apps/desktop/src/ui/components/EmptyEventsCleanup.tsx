/**
 * One-time offer per workspace to delete the empty "New event" entries that an
 * earlier bug left behind. Nothing is deleted without a click.
 */
import * as React from 'react';
import { Button } from './button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from './dialog';
import { getCurrentWorkspaceId, getProfileSetting, setProfileSetting } from '@/core/db';
import { findEmptyEvents, softDeleteEntity } from '@/core/entityStore';
import { eventBus } from '@/core/events';
import { useWorkspaceStore } from '@/store/workspaceStore';

const settingKey = (workspaceId: string) => `cleanup.emptyEvents.${workspaceId}`;

export function EmptyEventsCleanup(): React.ReactElement | null {
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const loading = useWorkspaceStore((s) => s.loading);
  const [found, setFound] = React.useState<{ workspaceId: string; ids: string[] } | null>(null);

  React.useEffect(() => {
    setFound(null);
    if (!workspaceId || loading || getCurrentWorkspaceId() !== workspaceId) return;
    let stale = false;
    void (async () => {
      if (await getProfileSetting(settingKey(workspaceId))) return;
      const ids = await findEmptyEvents();
      if (!stale && ids.length > 0) setFound({ workspaceId, ids });
    })().catch((err) => console.error('[cleanup] check failed:', err));
    return () => {
      stale = true;
    };
  }, [workspaceId, loading]);

  if (!found) return null;

  const finish = async (remove: boolean): Promise<void> => {
    setFound(null);
    try {
      if (remove) {
        for (const id of found.ids) await softDeleteEntity(id);
      }
      await setProfileSetting(settingKey(found.workspaceId), new Date().toISOString());
    } catch (err) {
      eventBus.emit('notification:show', {
        title: 'Cleanup failed',
        body: err instanceof Error ? err.message : String(err),
        type: 'error',
      });
    }
  };

  const count = found.ids.length;
  return (
    <Dialog open onOpenChange={(open) => !open && setFound(null)}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Delete empty events?</DialogTitle>
        </DialogHeader>
        <p className="mt-2 text-sm text-muted-foreground">
          This workspace holds {count} {count === 1 ? 'entry' : 'entries'} named “New event” without
          any content. An earlier error created them.
        </p>
        <div className="mt-3 flex gap-2">
          <Button variant="destructive" onClick={() => void finish(true)} className="flex-1">
            Delete
          </Button>
          <Button variant="outline" onClick={() => void finish(false)} className="flex-1">
            Keep them
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
