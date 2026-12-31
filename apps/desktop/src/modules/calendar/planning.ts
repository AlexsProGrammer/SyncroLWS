/** What the calendar does beyond its own events: time blocks and logging the past. */
import { t } from '@/i18n';
import { addAspect, addRelation, createEntity, getEntity, listByAspect } from '@/core/entityStore';
import { getProjectOf, projectRate } from '@/core/projects';
import { isTaskDone } from '@/core/tasks';
import { resolveToolInstance } from '@/core/toolInstances';
import type { CalendarItem } from '@/registry/capabilities';
import { toStored } from './eventData';

/** Open tasks that have no time block yet. */
export async function unplannedTasks(): Promise<{ id: string; title: string }[]> {
  const blocked = new Set((await listByAspect('calendar_event')).map((r) => r.core.id));
  return (await listByAspect('task'))
    .filter((r) => !blocked.has(r.core.id) && !isTaskDone(r.aspect.data))
    .map((r) => ({ id: r.core.id, title: r.core.title || t('Untitled task') }));
}

/** A time block: the task also becomes an event. It stays one entry. */
export async function planTask(
  entityId: string,
  start: Date,
  allDay: boolean,
  toolInstanceId?: string,
): Promise<void> {
  const entity = await getEntity(entityId);
  if (!entity || entity.aspects.some((a) => a.aspect_type === 'calendar_event')) return;
  await addAspect(entityId, {
    aspect_type: 'calendar_event',
    data: { ...toStored(start, null, allDay) },
    tool_instance_id: await resolveToolInstance('calendar', toolInstanceId),
  });
}

export const isPast = (item: CalendarItem, now = new Date()): boolean =>
  !item.allDay && item.aspectType !== 'time_log' && new Date(item.end ?? item.start) < now;

/** A time log with the times of a past event. */
export async function logTime(item: { entityId: string; title: string; start: Date; end: Date }): Promise<void> {
  const projectId = await getProjectOf(item.entityId);
  const project = projectId ? await getEntity(projectId) : null;
  const { core } = await createEntity({
    core: { title: item.title, parent_id: projectId ?? null },
    aspects: [
      {
        aspect_type: 'time_log',
        data: {
          start: item.start.toISOString(),
          end: item.end.toISOString(),
          duration_seconds: Math.round((item.end.getTime() - item.start.getTime()) / 1000),
          hourly_rate_cents: await projectRate(projectId),
          ...(project ? { project: project.core.title } : {}),
        },
        tool_instance_id: await resolveToolInstance('time-tracker'),
      },
    ],
  });
  // A project is the parent already; other sources are linked.
  if (item.entityId !== projectId) await addRelation(core.id, item.entityId, 'reference', { source: 'timer' });
}
