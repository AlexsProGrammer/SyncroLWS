import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  DndContext,
  DragOverlay,
  closestCorners,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  useDroppable,
  type DragStartEvent,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
  arrayMove,
} from '@dnd-kit/sortable';
import { eventBus } from '@/core/events';
import { useEntityList } from '@/ui/hooks/useEntityList';
import {
  createEntity,
  updateAspect,
} from '@/core/entityStore';
import { deleteWithUndo } from '@/core/trash';
import { run, reportError } from '@/core/feedback';
import { applyFilters, useFilters } from '@/core/filters';
import { useCurrentList } from '@/store/detailStore';
import { ToolToolbar } from '@/ui/components/ToolToolbar';
import { EmptyState } from '@/ui/components/EmptyState';
import { IconButton } from '@/ui/components/IconButton';
import { promptText } from '@/ui/components/ConfirmDialog';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { t } from '@/i18n';
import { useCardFacts } from './useCardFacts';
import { Button } from '@/ui/components/button';
import { Input } from '@/ui/components/input';
import { EntityRowContextMenu } from '@/ui/components/EntityRowContextMenu';
import { cn } from '@/lib/utils';
import type { TaskAspectData, TaskLabel } from '@syncrohws/shared-types';
import { KanbanCard, SortableKanbanCard, type CardFacts, type KanbanTaskItem } from './KanbanCard';
import { TaskTable } from './TaskTable';
import { columnName, priorityName, statusName } from './names';
import { statusOfColumn, type TaskStatus } from '@/core/columns';
import { nextOrder, placeAt, syncTask } from '@/core/tasks';
import {
  DEFAULT_COLUMNS,
  loadColumns,
  moveColumn,
  newColumn,
  saveColumns,
  type KanbanColumn,
} from '@/core/columns';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/ui/components/dialog';

// ── Types ─────────────────────────────────────────────────────────────────────

export type { KanbanColumn };
export { columnName };

/** Holds tasks whose column no longer exists, so that none is ever hidden. */
const WITHOUT_COLUMN: KanbanColumn = { id: '__none__', get name() { return t('Without column'); }, color: 'border-red-500/40' };

function dataOf(item: KanbanTaskItem): Partial<TaskAspectData> {
  return item.aspect.data as Partial<TaskAspectData>;
}

// ── Component ─────────────────────────────────────────────────────────────────

export function TasksView({ toolInstanceId }: { toolInstanceId?: string }): React.ReactElement {
  const { items: tasks } = useEntityList({ type: 'task', instance: toolInstanceId ?? null });
  const [columns, setColumns] = useState<KanbanColumn[]>(DEFAULT_COLUMNS);
  const [activeTask, setActiveTask] = useState<KanbanTaskItem | null>(null);
  const [filters, setFilters] = useFilters(toolInstanceId ?? 'tasks');
  const [priority, setPriority] = useState('');
  const [assignee, setAssignee] = useState('');
  const [labelId, setLabelId] = useState('');
  const [newColName, setNewColName] = useState('');
  const [view, setView] = useState(() => localStorage.getItem('tasks-view') ?? 'board');
  const chooseView = (next: string): void => {
    localStorage.setItem('tasks-view', next);
    setView(next);
  };
  /** The column being deleted, and where its tasks go. */
  const [deleting, setDeleting] = useState<{ id: string; target: string } | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    // Space picks up and drops a card, Enter opens it.
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
      keyboardCodes: { start: ['Space'], cancel: ['Escape'], end: ['Space', 'Enter'] },
    }),
  );

  const facts = useCardFacts(tasks);

  // ── Derived ───────────────────────────────────────────────────────────────

  const allLabels = useMemo(() => {
    const map = new Map<string, TaskLabel>();
    for (const t of tasks) {
      for (const l of dataOf(t).labels ?? []) {
        if (!map.has(l.id)) map.set(l.id, l);
      }
    }
    return [...map.values()];
  }, [tasks]);

  const allAssignees = useMemo(() => {
    const set = new Set<string>();
    for (const t of tasks) {
      const a = dataOf(t).assigned_to;
      if (a) set.add(a);
    }
    return [...set].sort();
  }, [tasks]);

  const filteredTasks = useMemo(
    () =>
      applyFilters(tasks, filters, (task) => ({
        text: `${task.core.title} ${task.core.description}`,
        tags: task.core.tags,
        project: task.core.parent_id,
        status: dataOf(task).column_id ?? 'todo',
        date: dataOf(task).due_date,
      })).filter(
        (task) =>
          (!priority || dataOf(task).priority === priority) &&
          (!assignee || dataOf(task).assigned_to === assignee) &&
          (!labelId || (dataOf(task).labels ?? []).some((l) => l.id === labelId)),
      ),
    [tasks, filters, priority, assignee, labelId],
  );
  useCurrentList(columns.flatMap((c) => filteredTasks.filter((task) => (dataOf(task).column_id ?? 'todo') === c.id).map((task) => task.core.id)));

  // ── Load ──────────────────────────────────────────────────────────────────

  const reloadColumns = useCallback(() => {
    void loadColumns(toolInstanceId)
      .then(setColumns)
      .catch((err) => reportError(t("The columns couldn't be loaded. Please try again."), err));
  }, [toolInstanceId]);

  useEffect(() => {
    reloadColumns();
    eventBus.on('sync:applied', reloadColumns);
    return () => eventBus.off('sync:applied', reloadColumns);
  }, [reloadColumns]);

  // ── Open detail (shared sheet) ────────────────────────────────────────────

  const openDetail = useCallback((id: string) => {
    eventBus.emit('nav:open-detail-sheet', { id, initialAspectType: 'task' });
  }, []);

  useEffect(() => {
    const onNav = ({ id, type }: { id: string; type: string }): void => {
      if (type === 'task') openDetail(id);
    };
    eventBus.on('nav:open-entity', onNav);
    return () => {
      eventBus.off('nav:open-entity', onNav);
    };
  }, [openDetail]);

  // ── Create ────────────────────────────────────────────────────────────────

  const createTask = useCallback(
    async (columnId?: string) => {
      const title = await promptText({ title: t('New task'), confirm: t('Create') });
      if (!title?.trim()) return;
      const colId = columnId ?? columns[0]?.id ?? 'todo';
      await run(
        async () =>
          createEntity({
            core: { title: title.trim() },
            aspects: [
              {
                aspect_type: 'task',
                data: {
                  status: statusOfColumn(columns.find((c) => c.id === colId)) ?? 'todo',
                  priority: 'medium',
                  column_id: colId,
                },
                tool_instance_id: toolInstanceId ?? null,
                sort_order: await nextOrder(toolInstanceId ?? null),
              },
            ],
          }),
        { error: t("The task couldn't be created. Please try again.") },
      );
    },
    [columns, toolInstanceId],
  );

  // ── Delete ────────────────────────────────────────────────────────────────

  const deleteTask = useCallback((id: string) => void deleteWithUndo(id, 'task'), []);

  // ── Columns ──────────────────────────────────────────────────────────────

  const changeColumns = useCallback(
    async (next: KanbanColumn[]) => {
      setColumns(next);
      if (!toolInstanceId) return;
      try {
        await saveColumns(toolInstanceId, next);
      } catch (err) {
        reportError(t("The columns couldn't be saved. Please try again."), err);
        reloadColumns();
      }
    },
    [toolInstanceId, reloadColumns],
  );

  /** Cards already in the column take its new status. */
  const setColumnStatus = useCallback(
    async (id: string, status: TaskStatus | undefined) => {
      const next = columns.map((c) => (c.id === id ? { ...c, status } : c));
      await changeColumns(next);
      if (!status) return;
      for (const task of tasks.filter((task) => dataOf(task).column_id === id)) {
        await run(() => updateAspect(task.aspect.id, { data: { status } }), {
          error: t("The task couldn't be changed. Please try again."),
        });
      }
    },
    [columns, tasks, changeColumns],
  );

  const addColumn = useCallback(() => {
    const name = newColName.trim();
    if (!name) return;
    void changeColumns([...columns, newColumn(name)]);
    setNewColName('');
  }, [newColName, columns, changeColumns]);

  const renameColumn = useCallback(
    (id: string, name: string) => {
      void changeColumns(columns.map((c) => (c.id === id ? { ...c, name } : c)));
    },
    [columns, changeColumns],
  );

  const deleteColumn = useCallback(
    async (colId: string, target: string) => {
      setDeleting(null);
      // Tasks first: if one fails, it stays visible under "Without column".
      for (const task of tasks.filter((task) => dataOf(task).column_id === colId)) {
        try {
          await updateAspect(task.aspect.id, { data: syncTask(columns, task.aspect.data, { column_id: target }) });
        } catch (err) {
          reportError(t("A task couldn'task be moved. Please try again."), err);
        }
      }
      await changeColumns(columns.filter((c) => c.id !== colId));
    },
    [columns, tasks, changeColumns],
  );

  const askDelete = useCallback(
    (colId: string) => {
      const target = columns.find((c) => c.id !== colId);
      if (!target) return;
      if (!tasks.some((t) => dataOf(t).column_id === colId)) void deleteColumn(colId, target.id);
      else setDeleting({ id: colId, target: target.id });
    },
    [columns, tasks, deleteColumn],
  );

  // ── Drag ─────────────────────────────────────────────────────────────────

  const onDragStart = useCallback(
    (event: DragStartEvent) => {
      const task = tasks.find((row) => row.core.id === event.active.id);
      setActiveTask(task ?? null);
    },
    [tasks],
  );

  const onDragEnd = useCallback(
    (event: DragEndEvent) => {
      setActiveTask(null);
      const { active, over } = event;
      if (!over) return;

      const task = tasks.find((row) => row.core.id === active.id);
      if (!task) return;
      const overTask = tasks.find((row) => row.core.id === over.id);
      const target = overTask ? dataOf(overTask).column_id : (over.id as string);
      // Only real columns are a target.
      if (!target || !columns.some((c) => c.id === target)) return;

      // All cards of the column, also the filtered ones, in their order.
      const inColumn = tasks.filter((row) => dataOf(row).column_id === target);
      const others = inColumn.filter((row) => row.core.id !== task.core.id);
      const from = inColumn.findIndex((row) => row.core.id === task.core.id);
      let index = others.length;
      if (overTask) {
        const to = inColumn.findIndex((row) => row.core.id === overTask.core.id);
        index =
          from >= 0
            ? arrayMove(inColumn, from, to).findIndex((row) => row.core.id === task.core.id)
            : to;
      }
      if (from === index && dataOf(task).column_id === target) return;

      const moves = placeAt(
        others.map((row) => ({ id: row.aspect.id, sort_order: row.aspect.sort_order })),
        task.aspect.id,
        index,
      );
      const move = async (): Promise<void> => {
        const data = syncTask(columns, task.aspect.data, { column_id: target });
        for (const { id, sort_order } of moves) {
          await updateAspect(id, id === task.aspect.id ? { sort_order, data } : { sort_order });
        }
      };
      void run(move, { error: t("The task couldn't be moved. Please try again."), retry: true });
    },
    [tasks, columns],
  );

  const tasksByColumn = useCallback(
    (colId: string): KanbanTaskItem[] =>
      filteredTasks.filter((t) => {
        const id = dataOf(t).column_id ?? 'todo';
        return colId === WITHOUT_COLUMN.id ? !columns.some((c) => c.id === id) : id === colId;
      }),
    [filteredTasks, columns],
  );
  const shownColumns =
    tasksByColumn(WITHOUT_COLUMN.id).length > 0 ? [WITHOUT_COLUMN, ...columns] : columns;

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <ToolToolbar
        instances={{ toolId: 'tasks', instanceId: toolInstanceId }}
        filters={{
          value: filters,
          onChange: setFilters,
          text: true,
          tags: [...new Set(tasks.flatMap((task) => task.core.tags))],
          project: true,
          status: columns.map((c) => ({ id: c.id, label: columnName(c) })),
          date: true,
          extra: [
            { label: t('All priorities'), value: priority, onChange: setPriority, options: ['low', 'medium', 'high', 'urgent'].map((id) => ({ id, label: priorityName(id) })) },
            ...(allAssignees.length ? [{ label: t('All assignees'), value: assignee, onChange: setAssignee, options: allAssignees.map((id) => ({ id, label: id })) }] : []),
            ...(allLabels.length ? [{ label: t('All labels'), value: labelId, onChange: setLabelId, options: allLabels.map((l) => ({ id: l.id, label: l.name })) }] : []),
          ],
        }}
        views={{
          value: view,
          onChange: chooseView,
          options: [
            { id: 'board', label: t('Board') },
            { id: 'list', label: t('List') },
          ],
        }}
        primaryAction={{ label: t('Task'), onClick: () => void createTask() }}
      />

      {tasks.length === 0 ? (
        <EmptyState
          text={t('A board shows your tasks in columns, from to do to done.')}
          action={t('Create a task')}
          onAction={() => void createTask()}
        />
      ) : (
        filteredTasks.length === 0 && <p className="px-4 pt-3 text-sm text-muted-foreground">{t('No results for these filters.')}</p>
      )}

      {view === 'list' && tasks.length > 0 && (
        <TaskTable tasks={filteredTasks} columns={columns} assignees={allAssignees} onOpen={openDetail} onDelete={deleteTask} />
      )}

      {/* ── Kanban columns ────────────────────────────────────────── */}
      {view === 'board' && <DndContext
        sensors={sensors}
        collisionDetection={closestCorners}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
      >
        <div className={cn('flex flex-1 gap-4 overflow-x-auto p-4', tasks.length === 0 && 'max-h-64')}>
          {shownColumns.map((col) => (
            <KanbanColumnView
              key={col.id}
              column={col}
              tasks={tasksByColumn(col.id)}
              facts={facts}
              editable={col.id !== WITHOUT_COLUMN.id}
              canRemove={columns.length > 1}
              onRemove={() => askDelete(col.id)}
              onRename={(name) => renameColumn(col.id, name)}
              onMove={(by) => void changeColumns(moveColumn(columns, col.id, by))}
              onStatus={(status) => void setColumnStatus(col.id, status)}
              onOpenTask={openDetail}
              onDeleteTask={deleteTask}
            />
          ))}

          <div className="flex min-w-[200px] flex-col items-center justify-start gap-2 pt-2">
            <Input
              value={newColName}
              onChange={(e) => setNewColName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && addColumn()}
              placeholder={t('New column…')} aria-label={t('New column')}
              className="h-8 text-xs"
            />
            <Button
              variant="outline"
              size="sm"
              onClick={addColumn}
              disabled={!newColName.trim()}
              className="w-full text-xs"
            >
              {t('+ Add Column')}
            </Button>
          </div>
        </div>

        <DragOverlay>{activeTask ? <KanbanCard item={activeTask} isOverlay /> : null}</DragOverlay>
      </DndContext>}

      <Dialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{t('Delete column')}</DialogTitle>
            <DialogDescription>{t('Where should its tasks go?')}</DialogDescription>
          </DialogHeader>
          <select
            aria-label={t('Target column')}
            className="h-9 rounded-md border border-border bg-background px-2 text-sm"
            value={deleting?.target ?? ''}
            onChange={(e) => setDeleting((d) => d && { ...d, target: e.target.value })}
          >
            {columns
              .filter((c) => c.id !== deleting?.id)
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {columnName(c)}
                </option>
              ))}
          </select>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDeleting(null)}>
              {t('Cancel')}
            </Button>
            <Button
              variant="destructive"
              onClick={() => deleting && void deleteColumn(deleting.id, deleting.target)}
            >
              {t('Delete column')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ── Column ────────────────────────────────────────────────────────────────────

interface KanbanColumnViewProps {
  column: KanbanColumn;
  tasks: KanbanTaskItem[];
  facts: Map<string, CardFacts>;
  editable: boolean;
  canRemove: boolean;
  onRemove: () => void;
  onRename: (name: string) => void;
  onMove: (by: -1 | 1) => void;
  onStatus: (status: TaskStatus | undefined) => void;
  onOpenTask: (id: string) => void;
  onDeleteTask: (id: string) => void;
}

function KanbanColumnView({
  column,
  tasks,
  facts,
  editable,
  canRemove,
  onRemove,
  onRename,
  onMove,
  onStatus,
  onOpenTask,
  onDeleteTask,
}: KanbanColumnViewProps): React.ReactElement {
  const { setNodeRef, isOver } = useDroppable({ id: column.id, disabled: !editable });
  const [name, setName] = useState<string | null>(null);

  const commit = (): void => {
    if (name?.trim() && name.trim() !== column.name) onRename(name.trim());
    setName(null);
  };

  return (
    <div
      ref={setNodeRef}
      className={cn(
        'flex min-w-[280px] flex-1 flex-col rounded-lg border-t-2 bg-muted/30 p-2',
        column.color,
        isOver && 'bg-accent/30',
      )}
    >
      <div className="mb-2 flex items-center justify-between px-1">
        {name === null ? (
          <h3
            className="text-sm font-semibold text-foreground"
            onDoubleClick={() => editable && setName(column.name)}
            title={editable ? t('Double-click to rename') : undefined}
            tabIndex={editable ? 0 : undefined}
            onKeyDown={(e) => editable && (e.key === 'Enter' || e.key === 'F2') && setName(column.name)}
          >
            {columnName(column)}
          </h3>
        ) : (
          <Input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commit();
              if (e.key === 'Escape') setName(null);
            }}
            className="h-7 w-40 text-sm"
          />
        )}
        <div className="flex items-center gap-1">
          <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
            {tasks.length}
          </span>
          {editable && (
            <>
              <IconButton label={t('Move column left')} onClick={() => onMove(-1)}>
                <ChevronLeft className="h-4 w-4" aria-hidden />
              </IconButton>
              <IconButton label={t('Move column right')} onClick={() => onMove(1)}>
                <ChevronRight className="h-4 w-4" aria-hidden />
              </IconButton>
            </>
          )}
          {editable && canRemove && (
            <IconButton label={t('Remove column')} onClick={onRemove} className="hover:text-destructive">
              <X className="h-4 w-4" aria-hidden />
            </IconButton>
          )}
        </div>
      </div>

      {editable && (
        <select
          aria-label={t('Status of the column {{name}}', { name: columnName(column) })}
          className="mb-2 h-6 rounded border border-transparent bg-transparent px-1 text-xs text-muted-foreground hover:border-border"
          value={statusOfColumn(column) ?? ''}
          onChange={(e) => onStatus((e.target.value || undefined) as TaskStatus | undefined)}
        >
          {!column.status && !statusOfColumn(column) && <option value="">{t('No status')}</option>}
          {(['todo', 'in_progress', 'done', 'cancelled'] as const).map((s) => (
            <option key={s} value={s}>
              {t('Status: {{status}}', { status: statusName(s) })}
            </option>
          ))}
        </select>
      )}

      <SortableContext items={tasks.map((t) => t.core.id)} strategy={verticalListSortingStrategy}>
        <div className="flex flex-1 flex-col gap-2 overflow-y-auto">
          {tasks.map((task) => (
            <EntityRowContextMenu
              key={task.core.id}
              entityId={task.core.id}
              existingTypes={['task']}
              openInitialAspectType="task"
              onDelete={() => onDeleteTask(task.core.id)}
            >
            <div className="group/card relative">
              <SortableKanbanCard item={task} facts={facts.get(task.core.id)} onClick={() => onOpenTask(task.core.id)} />
              <IconButton
                label={t('Delete task')}
                onClick={(e) => {
                  e.stopPropagation();
                  onDeleteTask(task.core.id);
                }}
                className="absolute right-1 top-1 h-6 min-w-6 opacity-60 hover:text-destructive hover:opacity-100 focus-visible:opacity-100"
              >
                <X className="h-3 w-3" aria-hidden />
              </IconButton>
            </div>
            </EntityRowContextMenu>
          ))}
          {tasks.length === 0 && (
            <div className="flex flex-1 items-center justify-center py-8 text-xs text-muted-foreground">
              {t('Drop tasks here')}
            </div>
          )}
        </div>
      </SortableContext>
    </div>
  );
}
