/** All boards with their name and a picture of the drawing. */
import * as React from 'react';
import { Pencil } from 'lucide-react';
import { convertFileSrc } from '@tauri-apps/api/core';
import { getCurrentWorkspaceId, openWorkspaceDB } from '@/core/db';
import { loadCanvasDocument, updateCore } from '@/core/entityStore';
import { getFile } from '@/core/fileStore';
import { renameToolInstance } from '@/core/toolInstances';
import { eventBus } from '@/core/events';
import { reportError, run } from '@/core/feedback';
import { useWorkspaceStore } from '@/store/workspaceStore';
import { promptText } from '@/ui/components/ConfirmDialog';
import { IconButton } from '@/ui/components/IconButton';
import { t } from '@/i18n';

async function previewOf(instance: string): Promise<string | null> {
  const workspaceId = getCurrentWorkspaceId();
  if (!workspaceId) return null;
  const ws = await openWorkspaceDB(workspaceId);
  const stored = await loadCanvasDocument(ws, instance);
  const hash = stored && (JSON.parse(stored.data) as { thumbnail_hash?: string | null }).thumbnail_hash;
  if (!hash) return null;
  return convertFileSrc((await getFile(ws, hash)).local_path);
}

async function rename(id: string, name: string): Promise<void> {
  const next = (await promptText({ title: t('Rename'), value: name, confirm: t('Save') }))?.trim();
  if (!next || next === name) return;
  await run(
    async () => {
      await renameToolInstance(id, next);
      const workspaceId = getCurrentWorkspaceId();
      const stored = workspaceId ? await loadCanvasDocument(await openWorkspaceDB(workspaceId), id) : null;
      // The drawing is found in the search under the name of its board.
      if (stored) await updateCore(stored.entityId, { title: next });
      await useWorkspaceStore.getState().loadWorkspaceTools();
      eventBus.emit('settings:tools-changed', undefined);
    },
    { error: t("The change couldn't be saved. Please try again.") },
  );
}

export function Overview({ onOpen }: { onOpen: (instanceId: string) => void }): React.ReactElement {
  const tools = useWorkspaceStore((s) => s.workspaceTools);
  const boards = React.useMemo(() => tools.filter((w) => w.tool_id === 'canvas'), [tools]);
  const [previews, setPreviews] = React.useState<Record<string, string | null>>({});

  React.useEffect(() => {
    let stale = false;
    const load = (): void => {
      void Promise.all(
        boards.map(async (b) => [b.id, await previewOf(b.id).catch(() => null)] as const),
      )
        .then((found) => !stale && setPreviews(Object.fromEntries(found)))
        .catch((err) => reportError(t('The drawing could not be opened'), err));
    };
    load();
    eventBus.on('files:changed', load);
    eventBus.on('sync:applied', load);
    return () => {
      stale = true;
      eventBus.off('files:changed', load);
      eventBus.off('sync:applied', load);
    };
  }, [boards]);

  return (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] content-start gap-3 overflow-auto p-4">
      {boards.map((board) => (
        <li key={board.id} className="rounded-lg border border-border bg-card p-2">
          <button type="button" className="block w-full" onClick={() => onOpen(board.id)} aria-label={t('Open {{name}}', { name: board.name })}>
            {previews[board.id] ? (
              <img src={previews[board.id]!} alt="" className="h-36 w-full rounded bg-white object-contain" />
            ) : (
              <span className="flex h-36 w-full items-center justify-center rounded bg-muted text-xs text-muted-foreground">{t('No preview yet')}</span>
            )}
          </button>
          <div className="mt-1 flex items-center gap-1">
            <span className="min-w-0 flex-1 truncate text-sm font-medium">{board.name}</span>
            <IconButton label={t('Rename {{name}}', { name: board.name })} onClick={() => void rename(board.id, board.name)}>
              <Pencil className="h-3.5 w-3.5" aria-hidden />
            </IconButton>
          </div>
        </li>
      ))}
    </ul>
  );
}
