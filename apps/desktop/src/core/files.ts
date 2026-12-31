/** A file as an entry: stored once by hash, then described by its aspect. */
import { t } from '@/i18n';
import { getCurrentWorkspaceId, openWorkspaceDB } from './db';
import { addRelation, createEntity } from './entityStore';
import { importFile, syncFiles } from './fileStore';
import { getProjectOf } from './projects';
import { assertCanMutate } from './permissions';

export async function addFileEntry(
  file: File,
  options: { projectId?: string; attachTo?: string } = {},
): Promise<string> {
  assertCanMutate();
  const workspaceId = getCurrentWorkspaceId();
  if (!workspaceId) throw new Error(t('Open a workspace to add files.'));
  // A file dropped on an entry belongs to the same project.
  const projectId = options.projectId ?? (options.attachTo ? await getProjectOf(options.attachTo) : null);
  const stored = await importFile(await openWorkspaceDB(workspaceId), file, file.name);
  const { core } = await createEntity({
    core: { title: file.name, parent_id: projectId ?? null },
    aspects: [
      {
        aspect_type: 'file_attachment',
        data: { hash: stored.hash, name: file.name, mime_type: stored.mime_type, size_bytes: stored.size_bytes },
      },
    ],
  });
  if (options.attachTo) await addRelation(options.attachTo, core.id, 'attachment');
  void syncFiles().catch((err) => console.warn('[files] upload failed:', err));
  return core.id;
}
