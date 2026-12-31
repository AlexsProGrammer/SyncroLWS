/**
 * The checklist of a task as rows. Enter adds a row below, Backspace in an empty
 * row removes it.
 */
import { t } from '@/i18n';
import * as React from 'react';
import type { ChecklistItem } from '@syncrohws/shared-types';
import { useDraft } from '@/ui/hooks/useDraft';
import { Input } from '@/ui/components/input';
import { Button } from '@/ui/components/button';

export function ChecklistEditor({
  items,
  onChange,
}: {
  items: ChecklistItem[];
  onChange: (items: ChecklistItem[]) => void;
}): React.ReactElement {
  const draft = useDraft(items, onChange);
  const rows = draft.value;
  const inputs = React.useRef(new Map<string, HTMLInputElement>());
  const [focusId, setFocusId] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!focusId) return;
    inputs.current.get(focusId)?.focus();
    setFocusId(null);
  }, [focusId, rows]);

  /** Anything but typing is saved at once. */
  function apply(next: ChecklistItem[]): void {
    draft.change(next);
    draft.flush();
  }

  function insert(at: number): void {
    const item = { id: crypto.randomUUID(), text: '', checked: false };
    apply([...rows.slice(0, at), item, ...rows.slice(at)]);
    setFocusId(item.id);
  }

  function remove(at: number): void {
    apply(rows.filter((_, i) => i !== at));
    const near = rows[at - 1] ?? rows[at + 1];
    if (near) setFocusId(near.id);
  }

  function move(at: number, by: -1 | 1): void {
    const to = at + by;
    if (to < 0 || to >= rows.length) return;
    const next = [...rows];
    [next[at], next[to]] = [next[to]!, next[at]!];
    apply(next);
  }

  const patch = (at: number, change: Partial<ChecklistItem>) =>
    rows.map((row, i) => (i === at ? { ...row, ...change } : row));

  return (
    <div
      className="flex flex-col gap-1"
      onFocus={draft.focus}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) draft.blur();
      }}
    >
      {rows.map((row, i) => (
        <div key={row.id} className="flex items-center gap-2">
          <input
            type="checkbox"
            aria-label={t('Done')}
            checked={row.checked}
            onChange={(e) => apply(patch(i, { checked: e.target.checked }))}
          />
          <Input
            ref={(el) => {
              if (el) inputs.current.set(row.id, el);
              else inputs.current.delete(row.id);
            }}
            aria-label={t('Checklist item')}
            value={row.text}
            onChange={(e) => draft.change(patch(i, { text: e.target.value }))}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                insert(i + 1);
              } else if (e.key === 'Backspace' && row.text === '') {
                e.preventDefault();
                remove(i);
              }
            }}
            className="h-8 flex-1 text-sm"
          />
          <button type="button" title={t('Move up')} className="px-1 text-muted-foreground" onClick={() => move(i, -1)}>
            ↑
          </button>
          <button type="button" title={t('Move down')} className="px-1 text-muted-foreground" onClick={() => move(i, 1)}>
            ↓
          </button>
          <button type="button" title={t('Remove')} className="px-1 text-muted-foreground" onClick={() => remove(i)}>
            ×
          </button>
        </div>
      ))}
      <Button type="button" variant="outline" size="sm" className="self-start text-xs" onClick={() => insert(rows.length)}>
        {t('+ Add item')}
      </Button>
    </div>
  );
}
