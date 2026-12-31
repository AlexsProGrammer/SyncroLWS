/** A link to an entry inside text. Stores the id and shows the current title. */
import { Node, mergeAttributes } from '@tiptap/core';
import { eventBus } from '@/core/events';
import { getEntity } from '@/core/entityStore';
import { openEntry } from '@/core/links';

export const EntityLink = Node.create({
  name: 'entityLink',
  group: 'inline',
  inline: true,
  atom: true,

  addAttributes() {
    return {
      id: { default: null, parseHTML: (el) => el.getAttribute('data-entity-link') },
      label: { default: '', parseHTML: (el) => el.textContent },
    };
  },

  parseHTML() {
    return [{ tag: 'span[data-entity-link]' }];
  },

  renderHTML({ node, HTMLAttributes }) {
    return [
      'span',
      mergeAttributes(HTMLAttributes, { 'data-entity-link': node.attrs['id'], class: 'wiki-link' }),
      String(node.attrs['label']),
    ];
  },

  renderText({ node }) {
    return `[[${node.attrs['label']}]]`;
  },

  addNodeView() {
    return ({ node }) => {
      const { id, label } = node.attrs as { id: string; label: string };
      const dom = document.createElement('span');
      dom.className = 'wiki-link';
      dom.dataset['entityLink'] = id;
      dom.textContent = label;
      let gone = false;
      const show = (): void =>
        void getEntity(id)
          .then((entity) => {
            if (gone) return;
            dom.textContent = entity ? entity.core.title || label : label;
            dom.classList.toggle('wiki-link-missing', !entity);
          })
          .catch(() => {});
      show();
      const events = ['core:updated', 'core:deleted', 'sync:applied'] as const;
      for (const e of events) eventBus.on(e, show);
      dom.addEventListener('click', () => void openEntry(id));
      return {
        dom,
        destroy: () => {
          gone = true;
          for (const e of events) eventBus.off(e, show);
        },
      };
    };
  },
});
