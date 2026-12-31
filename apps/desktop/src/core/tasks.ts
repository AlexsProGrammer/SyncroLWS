/**
 * Tasks as the board, the list, the calendar and Today see them: what "done"
 * means, and how status and column are kept the same.
 */
import { columnForStatus, loadColumns, statusOfColumn, type KanbanColumn, type TaskStatus } from './columns';
import { listByAspect, updateAspect } from './entityStore';
import type { EntityAspect, TaskAspectData, TaskLabel } from '@syncrohws/shared-types';

export function isTaskDone(data: Record<string, unknown>): boolean {
  const { status, column_id } = data as Partial<TaskAspectData>;
  return status === 'done' || (column_id === 'done' && (status ?? 'todo') === 'todo');
}

type Patch = Partial<Pick<TaskAspectData, 'status' | 'column_id'>> & Record<string, unknown>;

/**
 * A change to a task, completed so that status and column match: moving to a
 * column takes its status, and a new status moves the card to its column.
 */
export function syncTask(columns: KanbanColumn[], data: Record<string, unknown>, patch: Patch): Patch {
  const current = data as Partial<TaskAspectData>;
  if (patch.column_id !== undefined && patch.column_id !== current.column_id) {
    const status =
      statusOfColumn(columns.find((c) => c.id === patch.column_id)) ??
      // A column without meaning reopens a finished task.
      (current.status === 'done' ? 'todo' : undefined);
    return status ? { ...patch, status } : patch;
  }
  if (patch.status !== undefined && patch.status !== current.status) {
    const status = patch.status as TaskStatus;
    const at = columns.find((c) => c.id === current.column_id);
    if (statusOfColumn(at) === status) return patch;
    const target =
      columnForStatus(columns, status) ??
      // No column stands for it: leave one that stands for something else.
      (status !== 'cancelled' && statusOfColumn(at) !== undefined
        ? columns.find((c) => statusOfColumn(c) === undefined) ?? columns.find((c) => statusOfColumn(c) !== 'done')
        : undefined);
    return target ? { ...patch, column_id: target.id } : patch;
  }
  return patch;
}

/** Tick a task off, or open it again. It moves to the matching column, if the board has one. */
export async function setTaskDone(aspect: EntityAspect, done: boolean): Promise<void> {
  const columns = await loadColumns(aspect.tool_instance_id ?? undefined);
  await updateAspect(aspect.id, {
    data: syncTask(columns, aspect.data, { status: done ? 'done' : 'todo' }),
  });
}

// ── Order inside a column ─────────────────────────────────────────────────────

/** Room between two cards, so that a move saves only the moved one. */
export const ORDER_GAP = 1024;

export interface Ordered {
  id: string;
  sort_order: number;
}

/**
 * The new positions when `moved` goes to `index` of `others` (the column without
 * it). Usually only the moved card; all of them when there is no room left.
 */
export function placeAt(others: readonly Ordered[], moved: string, index: number): Ordered[] {
  const at = Math.max(0, Math.min(index, others.length));
  const before = others[at - 1]?.sort_order;
  const after = others[at]?.sort_order;
  let position: number | null = null;
  if (before === undefined && after === undefined) position = ORDER_GAP;
  else if (before === undefined) position = after! - ORDER_GAP;
  else if (after === undefined) position = before + ORDER_GAP;
  else if (after - before > 1) position = Math.floor((before + after) / 2);
  if (position !== null) return [{ id: moved, sort_order: position }];
  const all = [...others.slice(0, at), { id: moved, sort_order: NaN }, ...others.slice(at)];
  return all
    .map((row, i) => ({ id: row.id, sort_order: (i + 1) * ORDER_GAP }))
    .filter((row, i) => row.sort_order !== all[i]!.sort_order);
}

/** The position after the last card. */
export const endOfList = (rows: readonly { sort_order: number }[]): number =>
  rows.reduce((max, r) => Math.max(max, r.sort_order), 0) + ORDER_GAP;

/** The position for a new card on a board. */
export async function nextOrder(toolInstanceId: string | null): Promise<number> {
  return endOfList((await listByAspect('task', { tool_instance_id: toolInstanceId })).map((r) => r.aspect));
}

/** Rename, recolour (`label`) or remove (`null`) a label on the cards of a board. */
export async function relabelTasks(toolInstanceId: string | null, labelId: string, label: TaskLabel | null): Promise<void> {
  for (const { aspect } of await listByAspect('task', { tool_instance_id: toolInstanceId })) {
    const labels = (aspect.data as Partial<TaskAspectData>).labels ?? [];
    if (!labels.some((l) => l.id === labelId)) continue;
    await updateAspect(aspect.id, {
      data: { labels: labels.flatMap((l) => (l.id === labelId ? (label ? [label] : []) : [l])) },
    });
  }
}
