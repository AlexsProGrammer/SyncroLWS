/** The board as a table: sort by any column, edit in place. */
import * as React from 'react';
import { updateAspect, updateCore } from '@/core/entityStore';
import { isTaskDone, syncTask } from '@/core/tasks';
import type { KanbanColumn } from '@/core/columns';
import { run } from '@/core/feedback';
import { t } from '@/i18n';
import { useDraft } from '@/ui/hooks/useDraft';
import { EntityRowContextMenu } from '@/ui/components/EntityRowContextMenu';
import { toLocalInput } from '@/lib/utils';
import type { TaskAspectData } from '@syncrohws/shared-types';
import type { KanbanTaskItem } from './KanbanCard';
import { columnName, priorityName } from './names';

type Key = 'title' | 'column' | 'priority' | 'due' | 'assignee' | 'labels';

const PRIORITY_ORDER = ['low', 'medium', 'high', 'urgent'];

const dataOf = (item: KanbanTaskItem) => item.aspect.data as Partial<TaskAspectData>;

export function sortTasks(tasks: KanbanTaskItem[], key: Key, ascending: boolean, columns: KanbanColumn[]): KanbanTaskItem[] {
  const value = (task: KanbanTaskItem): string | number => {
    const data = dataOf(task);
    switch (key) {
      case 'title':
        return task.core.title.toLocaleLowerCase();
      case 'column':
        return columns.findIndex((c) => c.id === data.column_id);
      case 'priority':
        return PRIORITY_ORDER.indexOf(data.priority ?? 'medium');
      case 'due':
        return data.due_date ?? '';
      case 'assignee':
        return (data.assigned_to ?? '').toLocaleLowerCase();
      case 'labels':
        return (data.labels ?? []).map((l) => l.name.toLocaleLowerCase()).join(' ');
    }
  };
  return [...tasks].sort((a, b) => {
    const [x, y] = [value(a), value(b)];
    // Empty values last, in both directions.
    if ((x === '') !== (y === '')) return x === '' ? 1 : -1;
    const order = typeof x === 'number' ? x - (y as number) : x.localeCompare(y as string);
    return ascending ? order : -order;
  });
}

const failed = (): { error: string } => ({ error: t("The change couldn't be saved. Please try again.") });

interface Props {
  tasks: KanbanTaskItem[];
  columns: KanbanColumn[];
  assignees: string[];
  onOpen: (id: string) => void;
  onDelete: (id: string) => void;
}

export function TaskTable({ tasks, columns, assignees, onOpen, onDelete }: Props): React.ReactElement {
  const [sort, setSort] = React.useState<{ key: Key; ascending: boolean }>({ key: 'column', ascending: true });
  const rows = sortTasks(tasks, sort.key, sort.ascending, columns);
  const heads: [Key, string][] = [
    ['title', t('Title')],
    ['column', t('Column')],
    ['priority', t('Priority')],
    ['due', t('Due date')],
    ['assignee', t('Assignee')],
    ['labels', t('Labels')],
  ];
  return (
    <div className="min-h-0 flex-1 overflow-auto p-4">
      <table className="w-full border-collapse text-sm">
        <thead className="sticky top-0 bg-background">
          <tr className="border-b border-border text-left">
            <th className="w-8 p-1">
              <span className="sr-only">{t('Done')}</span>
            </th>
            {heads.map(([key, label]) => (
              <th key={key} className="p-1" aria-sort={sort.key === key ? (sort.ascending ? 'ascending' : 'descending') : 'none'}>
                <button
                  type="button"
                  className="text-xs font-semibold text-muted-foreground hover:text-foreground"
                  onClick={() => setSort({ key, ascending: sort.key === key ? !sort.ascending : true })}
                >
                  {label} {sort.key === key ? (sort.ascending ? '↑' : '↓') : ''}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((task) => (
            <Row key={task.core.id} task={task} columns={columns} onOpen={onOpen} onDelete={onDelete} />
          ))}
        </tbody>
      </table>
      <datalist id="task-assignees">
        {assignees.map((a) => (
          <option key={a} value={a} />
        ))}
      </datalist>
    </div>
  );
}

const cell = 'h-8 w-full rounded border border-transparent bg-transparent px-1 text-sm hover:border-border focus:border-border';

function Row({
  task,
  columns,
  onOpen,
  onDelete,
}: {
  task: KanbanTaskItem;
  columns: KanbanColumn[];
  onOpen: (id: string) => void;
  onDelete: (id: string) => void;
}): React.ReactElement {
  const data = dataOf(task);
  const save = (patch: Record<string, unknown>): void =>
    void run(() => updateAspect(task.aspect.id, { data: syncTask(columns, task.aspect.data, patch) }), failed());
  const title = useDraft(task.core.title, (value) => void run(() => updateCore(task.core.id, { title: value }), failed()));
  const assignee = useDraft(data.assigned_to ?? '', (value) => save({ assigned_to: value.trim() || null }));
  const done = isTaskDone(task.aspect.data);
  return (
    <EntityRowContextMenu entityId={task.core.id} existingTypes={['task']} openInitialAspectType="task" onDelete={() => onDelete(task.core.id)}>
      <tr className="border-b border-border/60">
        <td className="p-1">
          <input type="checkbox" aria-label={t('Done: {{title}}', { title: task.core.title })} checked={done} onChange={() => save({ status: done ? 'todo' : 'done' })} />
        </td>
        <td className="p-1">
          <div className="flex items-center gap-1">
            <input
              aria-label={t('Title')}
              className={`${cell} ${done ? 'line-through opacity-60' : ''}`}
              value={title.value}
              onChange={(e) => title.change(e.target.value)}
              onFocus={title.focus}
              onBlur={title.blur}
            />
            <button type="button" className="shrink-0 text-xs underline" onClick={() => onOpen(task.core.id)}>
              {t('Open')}
            </button>
          </div>
        </td>
        <td className="p-1">
          <select aria-label={t('Column')} className={cell} value={data.column_id ?? 'todo'} onChange={(e) => save({ column_id: e.target.value })}>
            {!columns.some((c) => c.id === data.column_id) && <option value={data.column_id ?? 'todo'}>{t('Without column')}</option>}
            {columns.map((c) => (
              <option key={c.id} value={c.id}>
                {columnName(c)}
              </option>
            ))}
          </select>
        </td>
        <td className="p-1">
          <select aria-label={t('Priority')} className={cell} value={data.priority ?? 'medium'} onChange={(e) => save({ priority: e.target.value })}>
            {PRIORITY_ORDER.map((p) => (
              <option key={p} value={p}>
                {priorityName(p)}
              </option>
            ))}
          </select>
        </td>
        <td className="p-1">
          <input
            type="date"
            aria-label={t('Due date')}
            className={cell}
            value={data.due_date ? toLocalInput(data.due_date, true) : ''}
            onChange={(e) => {
              if (!e.target.value) return save({ due_date: null });
              // The time of day of the old date is kept.
              const old = data.due_date ? new Date(data.due_date) : new Date(`${e.target.value}T12:00`);
              const [y, m, d] = e.target.value.split('-').map(Number);
              if (y! < 1000) return;
              old.setFullYear(y!, m! - 1, d!);
              save({ due_date: old.toISOString() });
            }}
          />
        </td>
        <td className="p-1">
          <input
            aria-label={t('Assignee')}
            list="task-assignees"
            className={cell}
            value={assignee.value}
            onChange={(e) => assignee.change(e.target.value)}
            onFocus={assignee.focus}
            onBlur={assignee.blur}
          />
        </td>
        <td className="p-1">
          <button type="button" className="flex flex-wrap gap-1" onClick={() => onOpen(task.core.id)} aria-label={t('Edit labels')}>
            {(data.labels ?? []).map((l) => (
              <span key={l.id} className="rounded-full px-2 py-0.5 text-xs text-white" style={{ backgroundColor: l.color }}>
                {l.name}
              </span>
            ))}
            {!data.labels?.length && <span className="text-xs text-muted-foreground">—</span>}
          </button>
        </td>
      </tr>
    </EntityRowContextMenu>
  );
}
