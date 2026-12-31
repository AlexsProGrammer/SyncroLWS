/** The editor is loaded on first use: the drawing library is large. */
// Here, not in the editor: the library reads the path while its chunk loads.
import './assetPath';
import React, { lazy, Suspense } from 'react';
import { ToolToolbar, addInstance } from '@/ui/components/ToolToolbar';
import { t } from '@/i18n';

const Board = lazy(() => import('./editor/Board').then((m) => ({ default: m.CanvasBoard })));

export function CanvasView(props: { toolInstanceId?: string }): React.ReactElement {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ToolToolbar
        instances={{ toolId: 'canvas', instanceId: props.toolInstanceId }}
        primaryAction={{ label: t('Board'), onClick: () => void addInstance('canvas') }}
      />
      <div className="min-h-0 flex-1">
        <Suspense fallback={<p className="p-4 text-sm text-muted-foreground">{t('Loading…')}</p>}>
          <Board {...props} />
        </Suspense>
      </div>
    </div>
  );
}
