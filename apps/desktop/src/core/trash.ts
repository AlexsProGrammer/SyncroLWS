/** Deleted entries: undo right away, restore later, or delete for good. */
import { getCurrentWorkspaceId, getWorkspaceDB, openWorkspaceDB } from './db';
import { filesOf, removeIfUnused } from './fileStore';
import { getEntity, purgeEntity, restoreEntity, softDeleteEntity } from './entityStore';
import { fileUsage } from './files';
import { confirmAction } from '@/ui/components/ConfirmDialog';
import { assertCanMutate } from './permissions';
import { run } from './feedback';
import { eventBus } from './events';
import { toast } from '@/ui/hooks/use-toast';
import { t } from '@/i18n';
import { aspectLabel } from '@/i18n/labels';

export const TRASH_DAYS = 30;
export const UNDO_MS = 8000;

export interface TrashEntry {
  id: string;
  title: string;
  deleted_at: string;
  /** Kind of the first aspect, if it has one. */
  kind: string | null;
}

export async function listTrash(search = ''): Promise<TrashEntry[]> {
  const rows = await getWorkspaceDB().select<TrashEntry[]>(
    `SELECT b.id, b.title, b.deleted_at,
            (SELECT a.aspect_type FROM entity_aspects a
              WHERE a.entity_id = b.id AND a.deleted_at = b.deleted_at
              ORDER BY a.sort_order, a.created_at LIMIT 1) AS kind
       FROM base_entities b
      WHERE b.deleted_at IS NOT NULL
      ORDER BY b.deleted_at DESC`,
  );
  const needle = search.trim().toLocaleLowerCase();
  return needle ? rows.filter((r) => r.title.toLocaleLowerCase().includes(needle)) : rows;
}

export const restoreFromTrash = restoreEntity;
/** Delete for good, together with the file content nothing else names. */
export async function purgeFromTrash(id: string): Promise<void> {
  const rows = await getWorkspaceDB().select<{ aspect_type: string; data: string }[]>(
    `SELECT aspect_type, data FROM entity_aspects WHERE entity_id = ?`,
    [id],
  );
  const hashes = new Set(
    rows.flatMap((row) => filesOf(row.aspect_type, JSON.parse(row.data) as Record<string, unknown>).map((f) => f.hash)),
  );
  await purgeEntity(id);
  const workspaceId = getCurrentWorkspaceId();
  if (hashes.size === 0 || !workspaceId) return;
  const ws = await openWorkspaceDB(workspaceId);
  for (const hash of hashes) await removeIfUnused(ws, hash);
}

/** Remove what was deleted more than 30 days ago. Returns how many. */
export async function emptyExpiredTrash(now = Date.now()): Promise<number> {
  try {
    assertCanMutate();
  } catch {
    return 0;
  }
  const before = new Date(now - TRASH_DAYS * 86_400_000).toISOString();
  const rows = await getWorkspaceDB().select<{ id: string }[]>(
    `SELECT id FROM base_entities WHERE deleted_at IS NOT NULL AND deleted_at < ?`,
    [before],
  );
  for (const { id } of rows) await purgeFromTrash(id);
  return rows.length;
}

/** A file that other entries use is only deleted after asking. */
async function mayDelete(id: string): Promise<boolean> {
  const file = (await getEntity(id))?.aspects.find((a) => a.aspect_type === 'file_attachment');
  const hash = file?.data['hash'] as string | undefined;
  if (!hash) return true;
  const used = await fileUsage(id, hash);
  if (!used.length) return true;
  return confirmAction({
    title: t('This file is used elsewhere'),
    description: t('It is used by: {{entries}}. Delete it anyway?', { entries: used.map((u) => u.title).join(', ') }),
    confirm: t('Delete'),
  });
}

/** Delete at once and offer “Undo” for a few seconds. */
export async function deleteWithUndo(id: string, kind?: string): Promise<void> {
  const deleted = await run(
    async () => {
      if (!(await mayDelete(id))) return false;
      await softDeleteEntity(id);
      return true;
    },
    { error: t("It couldn't be deleted. Please try again.") },
  );
  if (!deleted) return;
  toast({
    title: t('{{kind}} deleted', { kind: aspectLabel(kind ?? 'general') }),
    duration: UNDO_MS,
    actions: [
      {
        label: t('Undo'),
        onClick: () =>
          void run(() => restoreEntity(id), { error: t("It couldn't be restored. Please try again.") }),
      },
    ],
  });
}

eventBus.on('workspace:switched', () => {
  void emptyExpiredTrash().catch((err) => console.warn('[trash] emptying failed:', err));
});
