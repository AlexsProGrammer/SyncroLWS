/** The columns of one board, stored in the config of its tool instance. */
import { getToolConfig, updateToolConfig } from '@/core/toolInstances';

export interface KanbanColumn {
  id: string;
  name: string;
  color: string;
  status?: 'todo' | 'in_progress' | 'done' | 'cancelled';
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
