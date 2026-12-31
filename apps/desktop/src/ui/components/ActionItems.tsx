/** The actions of all tools for one entry, as menu items. Loaded when the menu opens. */
import * as React from 'react';
import { getEntity } from '@/core/entityStore';
import { getActions, runAction } from '@/registry/capabilities';
import type { HybridEntity } from '@syncrohws/shared-types';

export function ActionItems({
  entityId,
  item: Item,
}: {
  entityId: string;
  item: React.ComponentType<{ onSelect: () => void; children: React.ReactNode }>;
}): React.ReactElement {
  const [entity, setEntity] = React.useState<HybridEntity | null>(null);
  React.useEffect(() => {
    let stale = false;
    void getEntity(entityId).then((found) => {
      if (!stale) setEntity(found);
    });
    return () => {
      stale = true;
    };
  }, [entityId]);

  return (
    <>
      {entity &&
        getActions(entity).map((action) => (
          <Item key={action.id} onSelect={() => void runAction(action, entity)}>
            <action.icon className="mr-2 h-4 w-4" />
            {action.label}
          </Item>
        ))}
    </>
  );
}
