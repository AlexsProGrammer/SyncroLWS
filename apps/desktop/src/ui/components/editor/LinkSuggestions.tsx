/** The list that opens after `[[` or `@`. */
import { t } from '@/i18n';
import { reportError } from '@/core/feedback';
import * as React from 'react';
import type { Editor } from '@tiptap/core';
import { searchTargets } from '@/core/links';
import type { HybridEntity } from '@syncrohws/shared-types';

export interface Trigger {
  /** Characters before the cursor that the link replaces. */
  length: number;
  query: string;
}

/** `[[query` anywhere, or `@query` at the start or after a space. */
export function findTrigger(textBefore: string): Trigger | null {
  const match = /(?:\[\[([^[\]\n]{0,60})|(?:^|\s)@([^\s@[\]][^@[\]\n]{0,40}|))$/.exec(textBefore);
  if (!match) return null;
  const query = match[1] ?? match[2] ?? '';
  return { query, length: query.length + (match[1] !== undefined ? 2 : 1) };
}

export function LinkSuggestions({
  editor,
  keys,
}: {
  editor: Editor;
  /** The editor hands key presses to this while the list is open. */
  keys: React.MutableRefObject<((event: KeyboardEvent) => boolean) | null>;
}): React.ReactElement | null {
  const [trigger, setTrigger] = React.useState<Trigger | null>(null);
  const [items, setItems] = React.useState<HybridEntity[]>([]);
  const [active, setActive] = React.useState(0);

  React.useEffect(() => {
    const update = (): void => {
      const { $from, empty } = editor.state.selection;
      const before = empty ? $from.parent.textBetween(0, $from.parentOffset, undefined, '\ufffc') : '';
      setTrigger(editor.isEditable && !$from.parent.type.spec.code ? findTrigger(before) : null);
    };
    editor.on('transaction', update);
    return () => {
      editor.off('transaction', update);
    };
  }, [editor]);

  const query = trigger?.query;
  React.useEffect(() => {
    setActive(0);
    if (query === undefined) return setItems([]);
    let stale = false;
    void searchTargets(query, undefined, 8)
      .then((found) => !stale && setItems(found))
      .catch((err) => reportError(t('The search for links failed'), err));
    return () => {
      stale = true;
    };
  }, [query]);

  const choose = (entity: HybridEntity | undefined): void => {
    if (!entity || !trigger) return;
    const to = editor.state.selection.from;
    editor
      .chain()
      .focus()
      .insertContentAt({ from: to - trigger.length, to }, [
        { type: 'entityLink', attrs: { id: entity.core.id, label: entity.core.title || t('Untitled') } },
        { type: 'text', text: ' ' },
      ])
      .run();
    setTrigger(null);
  };

  const open = trigger !== null && items.length > 0;
  keys.current = open
    ? (event) => {
        if (event.key === 'ArrowDown') setActive((i) => (i + 1) % items.length);
        else if (event.key === 'ArrowUp') setActive((i) => (i + items.length - 1) % items.length);
        else if (event.key === 'Enter' || event.key === 'Tab') choose(items[active]);
        else if (event.key === 'Escape') setTrigger(null);
        else return false;
        return true;
      }
    : null;

  if (!open) return null;
  return (
    <ul role="listbox" aria-label={t('Link to')} className="mt-1 max-h-48 overflow-y-auto rounded-md border border-border bg-popover text-sm shadow-lg">
      {items.map((entity, i) => (
        <li key={entity.core.id} role="option" aria-selected={i === active}>
          <button
            type="button"
            // Before the editor loses the focus.
            onMouseDown={(e) => {
              e.preventDefault();
              choose(entity);
            }}
            className={`flex w-full justify-between gap-2 px-3 py-1.5 text-left ${i === active ? 'bg-accent' : ''}`}
          >
            <span className="truncate">{entity.core.title || t('Untitled')}</span>
            <span className="text-xs text-muted-foreground">{entity.aspects[0]?.aspect_type}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
