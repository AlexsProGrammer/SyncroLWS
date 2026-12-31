/** What "done" means for a task, shared by the board, the calendar and Today. */
import { loadColumns } from './columns';
import { updateAspect } from './entityStore';
import type { EntityAspect, TaskAspectData } from '@syncrohws/shared-types';

export function isTaskDone(data: Record<string, unknown>): boolean {
  const { status, column_id } = data as Partial<TaskAspectData>;
  return status === 'done' || column_id === 'done';
}

/** Tick a task off, or open it again. It moves to the matching column, if the board has one. */
export async function setTaskDone(aspect: EntityAspect, done: boolean): Promise<void> {
  const columns = await loadColumns(aspect.tool_instance_id ?? undefined);
  const column = done
    ? columns.find((c) => c.status === 'done' || c.id === 'done')
    : columns.find((c) => c.status === 'todo' || c.id === 'todo') ?? columns[0];
  await updateAspect(aspect.id, {
    data: { status: done ? 'done' : 'todo', ...(column ? { column_id: column.id } : {}) },
  });
}
