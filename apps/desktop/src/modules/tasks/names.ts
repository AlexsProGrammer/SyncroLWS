import { t } from '@/i18n';
import type { KanbanColumn } from '@/core/columns';

/** The default columns are shown in the language of the app; renamed ones as typed. */
export function columnName(column: KanbanColumn): string {
  const names: Record<string, string> = {
    'To Do': t('To Do'),
    'In Progress': t('In Progress'),
    Done: t('Done'),
    'Without column': t('Without column'),
  };
  return names[column.name] ?? column.name;
}

export const priorityName = (priority: string): string =>
  ({ low: t('Low'), medium: t('Medium'), high: t('High'), urgent: t('Urgent') })[priority] ?? priority;

export const statusName = (status: string): string =>
  ({ todo: t('To Do'), in_progress: t('In Progress'), done: t('Done'), cancelled: t('Cancelled') })[status] ?? status;
