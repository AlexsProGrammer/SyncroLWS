/**
 * Pictures in a text. They are stored as files (`hash`), so that the text holds
 * neither the picture itself nor a path of one device. Pictures with an address
 * keep working.
 */
import Image from '@tiptap/extension-image';
import type { Editor } from '@tiptap/core';
import { convertFileSrc } from '@tauri-apps/api/core';
import { getCurrentWorkspaceId, openWorkspaceDB } from '@/core/db';
import { getFile, importFile } from '@/core/fileStore';
import { reportError } from '@/core/feedback';
import { t } from '@/i18n';

async function workspace() {
  const id = getCurrentWorkspaceId();
  if (!id) throw new Error('No workspace is open.');
  return openWorkspaceDB(id);
}

export async function insertImageFiles(editor: Editor, files: File[], pos?: number): Promise<void> {
  try {
    const ws = await workspace();
    for (const file of files) {
      const { hash } = await importFile(ws, file, file.name);
      if (editor.isDestroyed) return;
      const node = { type: 'image', attrs: { hash, alt: file.name } };
      if (pos === undefined) editor.chain().focus().insertContent(node).run();
      else editor.chain().focus().insertContentAt(pos, node).run();
    }
  } catch (err) {
    reportError(t("The picture couldn't be added. Please try again."), err);
  }
}

export const StoredImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      hash: {
        default: null,
        parseHTML: (element) => element.getAttribute('data-hash'),
        renderHTML: (attributes) => (attributes['hash'] ? { 'data-hash': attributes['hash'] as string } : {}),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'img[data-hash]' }, { tag: 'img[src]' }];
  },

  addNodeView() {
    return ({ node }) => {
      const img = document.createElement('img');
      const { src, alt, hash } = node.attrs as { src?: string; alt?: string; hash?: string };
      img.alt = alt ?? '';
      if (src) img.src = src;
      else if (hash) {
        void workspace()
          .then((ws) => getFile(ws, hash))
          .then((file) => (img.src = convertFileSrc(file.local_path)))
          .catch((err: unknown) => {
            img.alt = `${t('The picture is not on this device yet.')} ${alt ?? ''}`;
            console.warn('[note image]', err);
          });
      }
      return { dom: img };
    };
  },
});
