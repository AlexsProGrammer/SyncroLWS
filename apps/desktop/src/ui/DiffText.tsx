/** A text with the characters marked that the other version does not have. */
import * as React from 'react';
import DiffMatchPatch from 'diff-match-patch';

const dmp = new DiffMatchPatch();

export function DiffText({ text, other }: { text: string; other: string }): React.ReactElement {
  const parts = dmp.diff_main(other, text);
  dmp.diff_cleanupSemantic(parts);
  return (
    <>
      {parts.map(([op, part], i) =>
        op === DiffMatchPatch.DIFF_DELETE ? null : op === DiffMatchPatch.DIFF_INSERT ? (
          // Underlined too, so that the difference does not depend on colour.
          <mark key={i} className="bg-amber-500/25 text-foreground underline decoration-amber-600">
            {part}
          </mark>
        ) : (
          <span key={i}>{part}</span>
        ),
      )}
    </>
  );
}
