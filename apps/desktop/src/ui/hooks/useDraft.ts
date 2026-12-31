import * as React from 'react';

/**
 * A field that is typed into: the text stays local, is saved a moment after the
 * last key and on leaving, and reloads are ignored while the field has the
 * focus. Without this a slow reload would undo letters typed in the meantime.
 */
export function useDraft<T>(value: T, save: (next: T) => void, delay = 400) {
  const [draft, setDraft] = React.useState(value);
  const focused = React.useRef(false);
  /** Typed but not saved. Holds `save` as it was then, for the right entry. */
  const pending = React.useRef<{ value: T; save: (next: T) => void } | null>(null);
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const flush = React.useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    const unsaved = pending.current;
    pending.current = null;
    unsaved?.save(unsaved.value);
  }, []);

  const latest = React.useRef(value);
  latest.current = value;

  React.useEffect(() => {
    if (!focused.current && !pending.current) setDraft(value);
  }, [value]);

  React.useEffect(() => flush, [flush]);

  return {
    value: draft,
    change(next: T) {
      setDraft(next);
      pending.current = { value: next, save };
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(flush, delay);
    },
    flush,
    focus() {
      focused.current = true;
    },
    blur() {
      focused.current = false;
      // Nothing typed: show a change that arrived while the field was focused.
      if (!pending.current) setDraft(latest.current);
      else flush();
    },
  };
}
