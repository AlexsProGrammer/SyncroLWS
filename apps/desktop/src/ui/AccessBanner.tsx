/** Says why the open workspace cannot be edited, and what can be done. */
import { confirmAction } from './components/ConfirmDialog';
import { t } from '@/i18n';
import * as React from 'react';
import { useWorkspaceStore } from '@/store/workspaceStore';
import { useProfileStore } from '@/store/profileStore';
import { keepLocalCopy } from '@/core/accessActions';
import { eventBus } from '@/core/events';
import { Button } from './components/button';

export function AccessBanner(): React.ReactElement | null {
  const activeId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const role = useWorkspaceStore(
    (s) => s.membership.find((m) => m.workspace_id === s.activeWorkspaceId)?.role,
  );
  const enterprise = useProfileStore(
    (s) => s.profiles.find((p) => p.id === s.activeProfileId)?.mode === 'enterprise',
  );
  const [busy, setBusy] = React.useState(false);

  if (!enterprise || !activeId || (role !== 'viewer' && role !== 'removed')) return null;

  async function run(work: () => Promise<void>): Promise<void> {
    setBusy(true);
    try {
      await work();
    } catch (err) {
      eventBus.emit('notification:show', {
        title: t('That did not work'),
        body: err instanceof Error ? err.message : String(err),
        type: 'error',
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div role="status" className="flex flex-wrap items-center gap-2 border-b border-border bg-amber-500/10 px-4 py-2 text-xs text-amber-700 dark:text-amber-400">
      {role === 'viewer' ? (
        <span>{t('You can view this workspace, but not change it.')}</span>
      ) : (
        <>
          <span>{t('This workspace was deleted or is no longer shared with you. It is read-only.')}</span>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(() => keepLocalCopy(activeId))}>
            {t('Keep a local copy')}
          </Button>
          <Button size="sm" variant="outline" disabled={busy}
            onClick={async () => {
              if (await confirmAction({ title: t('Remove this workspace from this device?'), confirm: t('Remove'), destructive: true })) {
                void run(() => useWorkspaceStore.getState().deleteWorkspace(activeId));
              }
            }}>
            {t('Remove from this device')}
          </Button>
        </>
      )}
    </div>
  );
}
