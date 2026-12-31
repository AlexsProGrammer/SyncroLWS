/**
 * Radix gives the focus back to a `DialogTrigger`; our dialogs are opened from
 * code, so remember what had the focus when the content was first drawn.
 */
import * as React from 'react';

export function useReturnFocus() {
  const before = React.useRef<HTMLElement | null>(null);
  const marker = React.useMemo(
    () =>
      function Remember(): null {
        // During the first render, before anything inside takes the focus.
        React.useState(() => {
          before.current = document.activeElement as HTMLElement | null;
          return null;
        });
        return null;
      },
    [],
  );
  const onCloseAutoFocus = React.useCallback((event: Event) => {
    if (!before.current?.isConnected) return;
    event.preventDefault();
    before.current.focus();
  }, []);
  return { Remember: marker, onCloseAutoFocus };
}
