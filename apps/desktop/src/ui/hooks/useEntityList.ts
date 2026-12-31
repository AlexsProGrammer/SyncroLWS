/**
 * The entries of one kind, kept current row by row: a change to an entry that is
 * not in the list and does not match the filter costs at most one small lookup,
 * and nothing is rendered again.
 */
import { t } from '@/i18n';
import { reportError } from '@/core/feedback';
import { useCallback, useEffect, useRef, useState } from 'react';
import { eventBus } from '@/core/events';
import { getEntities, listByAspect, type AspectWithCore } from '@/core/entityStore';
import { descendantIds } from '@/core/projects';
import type { AspectType, EntityAspect, EntityCore } from '@syncrohws/shared-types';

export interface EntityListFilter {
  type: AspectType;
  /** A tool instance; `null` for entries on none; leave out for all. */
  instance?: string | null;
  project?: string;
  /** Range of `start` in the aspect data. */
  from?: string;
  to?: string;
}

const inOrder = (a: AspectWithCore, b: AspectWithCore) =>
  a.aspect.sort_order - b.aspect.sort_order || a.aspect.created_at.localeCompare(b.aspect.created_at);

export function useEntityList({ type, instance, project, from, to }: EntityListFilter) {
  const [items, setItems] = useState<AspectWithCore[]>([]);
  const ids = useRef(new Set<string>());
  /** Full loads; a slower older one must not win. */
  const loads = useRef(0);
  const members = useRef<Set<string> | null>(null);

  const publish = useCallback((next: (rows: AspectWithCore[]) => AspectWithCore[]) => {
    setItems((rows) => {
      const result = next(rows);
      ids.current = new Set(result.map((r) => r.core.id));
      return result;
    });
  }, []);

  const reload = useCallback(async (): Promise<void> => {
    const seq = ++loads.current;
    try {
      let rows = await listByAspect(type, {
        ...(instance !== undefined ? { tool_instance_id: instance } : {}),
        from,
        to,
      });
      if (project) {
        members.current = new Set(await descendantIds(project));
        rows = rows.filter((r) => members.current!.has(r.core.id));
      }
      if (seq === loads.current) publish(() => rows);
    } catch (err) {
      reportError(t('The list could not be loaded'), err);
    }
  }, [type, instance, project, from, to, publish]);

  const matching = useCallback(
    (core: EntityCore, aspect: EntityAspect): boolean => {
      if (aspect.aspect_type !== type) return false;
      if (instance !== undefined && aspect.tool_instance_id !== instance) return false;
      const start = aspect.data['start'] as string | undefined;
      if (from !== undefined && !(start && start >= from)) return false;
      if (to !== undefined && !(start && start < to)) return false;
      return !project || (core.parent_id !== null && (core.parent_id === project || !!members.current?.has(core.parent_id)));
    },
    [type, instance, project, from, to],
  );

  const remove = useCallback(
    (id: string) => {
      if (ids.current.has(id)) publish((rows) => rows.filter((r) => r.core.id !== id));
    },
    [publish],
  );

  /** Read one entry again and place, replace or drop its row. */
  const refresh = useCallback(
    async (id: string): Promise<void> => {
      const seq = loads.current;
      const [entity] = await getEntities([id]);
      if (seq !== loads.current) return;
      const aspect = entity?.aspects.find((a) => matching(entity.core, a));
      if (!entity || !aspect) return remove(id);
      members.current?.add(id);
      const row = { core: entity.core, aspect };
      publish((rows) => {
        const at = rows.findIndex((r) => r.core.id === id);
        // A moved card changes its place.
        if (at >= 0) return rows.map((r, i) => (i === at ? row : r)).sort(inOrder);
        return [...rows, row].sort(inOrder);
      });
    },
    [matching, publish, remove],
  );

  useEffect(() => {
    void reload();
    const update = (id: string) => void refresh(id).catch((err) => reportError(t('The list could not be updated'), err));

    const onCreated = ({ core, aspects }: { core: EntityCore; aspects: EntityAspect[] }) => {
      if (aspects.some((a) => a.aspect_type === type)) update(core.id);
    };
    const onCore = ({ core }: { core: EntityCore }) => {
      // In a project list a changed parent can move an entry in or out.
      if (ids.current.has(core.id) || (project && core.parent_id)) update(core.id);
    };
    const onDeleted = ({ id }: { id: string }) => remove(id);
    const onAspect = ({ aspect }: { aspect: EntityAspect }) => {
      if (aspect.aspect_type === type) update(aspect.entity_id);
    };
    const onRemoved = ({ entity_id, aspect_type }: { entity_id: string; aspect_type: AspectType }) => {
      if (aspect_type === type) update(entity_id);
    };
    let pending: ReturnType<typeof setTimeout> | null = null;
    const onSynced = ({ aspectTypes }: { aspectTypes: AspectType[] }) => {
      if (aspectTypes.length > 0 && !aspectTypes.includes(type)) return;
      pending ??= setTimeout(() => {
        pending = null;
        void reload();
      }, 50);
    };

    eventBus.on('core:created', onCreated);
    eventBus.on('core:updated', onCore);
    eventBus.on('core:deleted', onDeleted);
    eventBus.on('aspect:added', onAspect);
    eventBus.on('aspect:updated', onAspect);
    eventBus.on('aspect:removed', onRemoved);
    eventBus.on('sync:applied', onSynced);
    return () => {
      loads.current++;
      if (pending) clearTimeout(pending);
      eventBus.off('core:created', onCreated);
      eventBus.off('core:updated', onCore);
      eventBus.off('core:deleted', onDeleted);
      eventBus.off('aspect:added', onAspect);
      eventBus.off('aspect:updated', onAspect);
      eventBus.off('aspect:removed', onRemoved);
      eventBus.off('sync:applied', onSynced);
    };
  }, [type, project, reload, refresh, remove]);

  return { items, reload };
}
