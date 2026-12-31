/** The editor is loaded on first use: the drawing library is large. */
// Here, not in the editor: the library reads the path while its chunk loads.
import './assetPath';
import React, { lazy, Suspense } from 'react';

const Board = lazy(() => import('./editor/Board').then((m) => ({ default: m.CanvasBoard })));

export function CanvasView(props: { toolInstanceId?: string }): React.ReactElement {
  return (
    <Suspense fallback={<p className="p-4 text-sm text-muted-foreground">Loading…</p>}>
      <Board {...props} />
    </Suspense>
  );
}
