/** A click on `[[Title]]` text: open the entry, or offer to create the note. */
import { createEntity } from '@/core/entityStore';
import { eventBus } from '@/core/events';
import { openEntry, titleIndex } from '@/core/links';

export async function openByTitle(title: string): Promise<void> {
  try {
    const name = title.trim();
    const ids = (await titleIndex()).get(name.toLocaleLowerCase()) ?? [];
    if (ids.length === 1) return await openEntry(ids[0]!);
    if (ids.length > 1) {
      eventBus.emit('notification:show', {
        title: 'Unclear link',
        body: `Several entries are called “${name}”. Type [[ to choose one.`,
        type: 'warning',
      });
      return;
    }
    if (!window.confirm(`There is no “${name}”. Create a note with this title?`)) return;
    const { core } = await createEntity({ core: { title: name }, aspects: [{ aspect_type: 'note' }] });
    await openEntry(core.id);
  } catch (err) {
    console.error('[links] opening failed:', err);
  }
}
