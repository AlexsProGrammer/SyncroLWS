/** The columns and labels of one board, stored in the config of its tool instance. */
import { getToolConfig, updateToolConfig } from '@/core/toolInstances';
import type { TaskLabel } from '@syncrohws/shared-types';

export type TaskStatus = 'todo' | 'in_progress' | 'done' | 'cancelled';

export interface KanbanColumn {
  id: string;
  name: string;
  color: string;
  status?: TaskStatus;
}

/** The ids are those of existing tasks; new columns get random ones. */
export const DEFAULT_COLUMNS: KanbanColumn[] = [
  { id: 'todo', name: 'To Do', color: 'border-blue-500/40', status: 'todo' },
  { id: 'in_progress', name: 'In Progress', color: 'border-yellow-500/40', status: 'in_progress' },
  { id: 'done', name: 'Done', color: 'border-green-500/40', status: 'done' },
];

export async function loadColumns(instanceId?: string): Promise<KanbanColumn[]> {
  if (!instanceId) return DEFAULT_COLUMNS;
  const { columns } = await getToolConfig(instanceId);
  return Array.isArray(columns) && columns.length > 0 ? (columns as KanbanColumn[]) : DEFAULT_COLUMNS;
}

export async function saveColumns(instanceId: string, columns: KanbanColumn[]): Promise<void> {
  await updateToolConfig(instanceId, { columns });
}

export async function loadLabels(instanceId?: string): Promise<TaskLabel[]> {
  if (!instanceId) return [];
  const { labels } = await getToolConfig(instanceId);
  return Array.isArray(labels) ? (labels as TaskLabel[]) : [];
}

export async function saveLabels(instanceId: string, labels: TaskLabel[]): Promise<void> {
  await updateToolConfig(instanceId, { labels });
}

export function newColumn(name: string): KanbanColumn {
  return { id: crypto.randomUUID(), name, color: 'border-muted-foreground/40' };
}

export function moveColumn(columns: KanbanColumn[], id: string, by: -1 | 1): KanbanColumn[] {
  const from = columns.findIndex((c) => c.id === id);
  const to = from + by;
  if (from < 0 || to < 0 || to >= columns.length) return columns;
  const next = [...columns];
  [next[from], next[to]] = [next[to]!, next[from]!];
  return next;
}

/** What a column stands for. Columns saved before there were statuses fall back to their id. */
export function statusOfColumn(column: KanbanColumn | undefined): TaskStatus | undefined {
  if (!column) return undefined;
  if (column.status) return column.status;
  return column.id === 'todo' || column.id === 'in_progress' || column.id === 'done' ? column.id : undefined;
}

export const columnForStatus = (columns: KanbanColumn[], status: TaskStatus): KanbanColumn | undefined =>
  columns.find((c) => statusOfColumn(c) === status);
