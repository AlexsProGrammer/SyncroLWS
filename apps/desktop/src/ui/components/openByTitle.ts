/** A click on `[[Title]]` text: open the entry, or offer to create the note. */
import { createEntity } from '@/core/entityStore';
import { eventBus } from '@/core/events';
import { openEntry, titleIndex } from '@/core/links';
import { reportError } from '@/core/feedback';
import { confirmAction } from './ConfirmDialog';
import { t } from '@/i18n';

export async function openByTitle(title: string): Promise<void> {
  try {
    const name = title.trim();
    const ids = (await titleIndex()).get(name.toLocaleLowerCase()) ?? [];
    if (ids.length === 1) return await openEntry(ids[0]!);
    if (ids.length > 1) {
      eventBus.emit('notification:show', {
        title: t('Unclear link'),
        body: t('Several entries are called “{{name}}”. Type [[ to choose one.', { name }),
        type: 'warning',
      });
      return;
    }
    const ok = await confirmAction({
      title: t('There is no “{{name}}”. Create a note with this title?', { name }),
      confirm: t('Create note'),
      destructive: false,
    });
    if (!ok) return;
    const { core } = await createEntity({ core: { title: name }, aspects: [{ aspect_type: 'note' }] });
    await openEntry(core.id);
  } catch (err) {
    reportError(t("The link couldn't be opened. Please try again."), err);
  }
}
