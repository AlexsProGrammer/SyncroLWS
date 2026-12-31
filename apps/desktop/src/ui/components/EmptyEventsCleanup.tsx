/**
 * One-time offers per workspace to delete entries that are of no use: empty
 * "New event" entries of an earlier bug, and breaks of the focus timer. Nothing
 * is deleted without a click.
 */
import { t } from '@/i18n';
import { reportError } from '@/core/feedback';
import * as React from 'react';
import { Button } from './button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from './dialog';
import { getCurrentWorkspaceId, getProfileSetting, setProfileSetting } from '@/core/db';
import { findBreakEntries, findEmptyEvents, softDeleteEntity } from '@/core/entityStore';
import { eventBus } from '@/core/events';
import { useWorkspaceStore } from '@/store/workspaceStore';

interface Offer {
  key: string;
  find: () => Promise<string[]>;
  title: string;
  text: (count: string) => string;
}

const OFFERS: Offer[] = [
  {
    key: 'cleanup.emptyEvents',
    find: findEmptyEvents,
    get title() { return t('Delete empty events?'); },
    text: (count) => t('This workspace holds {{count}} named “New event” without any content. An earlier error created them.', { count }),
  },
  {
    key: 'cleanup.breaks',
    find: findBreakEntries,
    get title() { return t('Delete saved breaks?'); },
    text: (count) => t('This workspace holds {{count}} of focus timer breaks. Breaks are not saved any more.', { count }),
  },
];

export function EmptyEventsCleanup(): React.ReactElement | null {
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const loading = useWorkspaceStore((s) => s.loading);
  const [found, setFound] = React.useState<{ workspaceId: string; ids: string[]; offer: Offer } | null>(null);

  React.useEffect(() => {
    setFound(null);
    if (!workspaceId || loading || getCurrentWorkspaceId() !== workspaceId) return;
    let stale = false;
    void (async () => {
      for (const offer of OFFERS) {
        if (await getProfileSetting(`${offer.key}.${workspaceId}`)) continue;
        const ids = await offer.find();
        if (ids.length > 0) {
          if (!stale) setFound({ workspaceId, ids, offer });
          return;
        }
      }
    })().catch((err) => reportError(t('The check for empty events failed'), err));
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
      await setProfileSetting(`${found.offer.key}.${found.workspaceId}`, new Date().toISOString());
    } catch (err) {
      eventBus.emit('notification:show', {
        title: t('Cleanup failed'),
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
          <DialogTitle>{found.offer.title}</DialogTitle>
        </DialogHeader>
        <p className="mt-2 text-sm text-muted-foreground">
          {found.offer.text(`${count} ${count === 1 ? 'entry' : 'entries'}`)}
        </p>
        <div className="mt-3 flex gap-2">
          <Button variant="destructive" onClick={() => void finish(true)} className="flex-1">
            {t('Delete')}
          </Button>
          <Button variant="outline" onClick={() => void finish(false)} className="flex-1">
            {t('Keep them')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
