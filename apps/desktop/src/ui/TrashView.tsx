/** Deleted entries of the workspace: search, restore or delete for good. */
import * as React from 'react';
import { listTrash, purgeFromTrash, restoreFromTrash, TRASH_DAYS, type TrashEntry } from '@/core/trash';
import { run } from '@/core/feedback';
import { t } from '@/i18n';
import { formatDateTime } from '@/i18n/format';
import { aspectLabel } from '@/i18n/labels';
import { useWorkspaceStore } from '@/store/workspaceStore';
import { useEntityEvents } from './hooks/useEntityEvents';
import { Button } from './components/button';
import { Input } from './components/input';
import { EmptyState } from './components/EmptyState';
import { confirmAction } from './components/ConfirmDialog';

export function TrashView(): React.ReactElement {
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const [search, setSearch] = React.useState('');
  const [items, setItems] = React.useState<TrashEntry[] | null>(null);

  const load = React.useCallback(async () => {
    const found = await run(() => listTrash(search), { error: t("The trash couldn't be loaded. Please try again.") });
    if (found) setItems(found);
  }, [search]);
  React.useEffect(() => void load(), [load, workspaceId]);
  useEntityEvents(() => void load());

  const restore = async (id: string): Promise<void> => {
    await run(() => restoreFromTrash(id), {
      success: t('Restored'),
      error: t("It couldn't be restored. Please try again."),
    });
    await load();
  };

  const purge = async (ids: string[], title: string): Promise<void> => {
    const ok = await confirmAction({
      title,
      description: t('This removes it on all your devices and cannot be undone.'),
      confirm: t('Delete for good'),
    });
    if (!ok) return;
    await run(
      async () => {
        for (const id of ids) await purgeFromTrash(id);
      },
      { error: t("It couldn't be deleted. Please try again.") },
    );
    await load();
  };

  return (
    <div className="flex flex-1 flex-col gap-3 overflow-hidden p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Input aria-label={t('Search the trash')} placeholder={t('Search the trash')} value={search} onChange={(e) => setSearch(e.target.value)} className="h-8 w-64" />
        <p className="text-xs text-muted-foreground">
          {t('Entries are deleted for good after {{days}} days.', { days: TRASH_DAYS })}
        </p>
        {!!items?.length && !search && (
          <Button
            variant="outline"
            size="sm"
            className="ml-auto"
            onClick={() => void purge(items.map((i) => i.id), t('Empty the trash?'))}
          >
            {t('Empty the trash')}
          </Button>
        )}
      </div>

      {items?.length === 0 ? (
        <EmptyState text={search ? t('No results.') : t('The trash is empty. Deleted entries can be restored from here.')} />
      ) : (
        <ul className="flex-1 space-y-1 overflow-y-auto">
          {items?.map((item) => (
            <li key={item.id} className="flex items-center gap-2 rounded-md border border-border px-3 py-2 text-sm">
              <span className="min-w-0 flex-1 truncate">{item.title || t('Untitled')}</span>
              <span className="text-xs text-muted-foreground">
                {aspectLabel(item.kind ?? 'general')} · {formatDateTime(item.deleted_at)}
              </span>
              <Button size="sm" variant="outline" onClick={() => void restore(item.id)}>
                {t('Restore')}
              </Button>
              <Button size="sm" variant="ghost" className="text-destructive" onClick={() => void purge([item.id], t('Delete for good?'))}>
                {t('Delete for good')}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
