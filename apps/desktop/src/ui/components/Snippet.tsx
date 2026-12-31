import * as React from 'react';
import { MARK_END, MARK_START } from '@/core/search';

/** A search excerpt with the matches highlighted. */
export function Snippet({ text }: { text: string }): React.ReactElement {
  const parts = text.split(new RegExp(`[${MARK_START}${MARK_END}]`));
  return (
    <span className="truncate text-xs text-muted-foreground">
      {parts.map((part, i) =>
        // Every second part lies between a start and an end mark.
        i % 2 === 1 ? (
          <mark key={i} className="rounded-sm bg-primary/20 text-foreground">
            {part}
          </mark>
        ) : (
          part
        ),
      )}
    </span>
  );
}
