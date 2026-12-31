import * as React from 'react';
import { eventBus } from '@/core/events';
import { useDetail } from '@/store/detailStore';

// The sheet brings the editor with it, so it is loaded when first opened.
const EntityDetailSheet = React.lazy(() =>
  import('./EntityDetailSheet').then((m) => ({ default: m.EntityDetailSheet })),
);

/** Opens the detail view for `nav:open-detail-sheet`, so no module has to own it. */
export function EntityDetailSheetHost(): React.ReactElement | null {
  const entityId = useDetail((s) => s.entityId);
  const tab = useDetail((s) => s.tab);

  React.useEffect(() => {
    const onOpen = ({ id, initialAspectType }: { id: string; initialAspectType?: string }): void =>
      useDetail.getState().open(id, initialAspectType);
    eventBus.on('nav:open-detail-sheet', onOpen);
    return () => eventBus.off('nav:open-detail-sheet', onOpen);
  }, []);

  if (!entityId) return null;
  return (
    <React.Suspense fallback={null}>
      <EntityDetailSheet
        entityId={entityId}
        open
        onOpenChange={(open) => !open && useDetail.getState().close()}
        initialTab={tab}
      />
    </React.Suspense>
  );
}
