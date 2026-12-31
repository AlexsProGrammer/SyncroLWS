/** A file as an entry: stored once by hash, then described by its aspect. */
import { t } from '@/i18n';
import { getCurrentWorkspaceId, openWorkspaceDB } from './db';
import { addRelation, createEntity, getEntities, listByAspect, listRelations, updateAspect, updateCore } from './entityStore';
import { FILE_ASPECTS, filesOf, importFile, syncFiles } from './fileStore';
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

export interface FileUse {
  id: string;
  title: string;
}

/** Entries that link to a file, or show its content (pictures in notes and drawings). */
export async function fileUsage(entityId: string, hash: string): Promise<FileUse[]> {
  const ids = new Set(
    (await listRelations(entityId)).map((r) => (r.from_entity_id === entityId ? r.to_entity_id : r.from_entity_id)),
  );
  for (const type of FILE_ASPECTS) {
    // Another attachment entry of the same content keeps its own file.
    if (type === 'file_attachment') continue;
    for (const { core, aspect } of await listByAspect(type)) {
      if (filesOf(type, aspect.data).some((f) => f.hash === hash)) ids.add(core.id);
    }
  }
  ids.delete(entityId);
  return (await getEntities([...ids]))
    .filter((e) => !e.core.deleted_at)
    .map((e) => ({ id: e.core.id, title: e.core.title || t('Untitled') }));
}

export async function renameFile(entityId: string, aspectId: string, name: string): Promise<void> {
  await updateAspect(aspectId, { data: { name } });
  await updateCore(entityId, { title: name });
}
