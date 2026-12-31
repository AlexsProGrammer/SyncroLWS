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
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { eventBus } from '@/core/events';
import { useEntityEvents } from '@/ui/hooks/useEntityEvents';
import {
  createEntity,
  listByAspect,
  softDeleteEntity,
  updateAspect,
} from '@/core/entityStore';
import { Button } from '@/ui/components/button';
import { Input } from '@/ui/components/input';
import { EntityRowContextMenu } from '@/ui/components/EntityRowContextMenu';
import { cn } from '@/lib/utils';
import type { TaskAspectData, TaskLabel } from '@syncrohws/shared-types';
import { KanbanCard, SortableKanbanCard, type KanbanTaskItem } from './KanbanCard';
import {
  KanbanFilters,
  type KanbanFilterState,
  DEFAULT_FILTERS,
} from './KanbanFilters';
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

/** Holds tasks whose column no longer exists, so that none is ever hidden. */
const WITHOUT_COLUMN: KanbanColumn = { id: '__none__', name: 'Without column', color: 'border-red-500/40' };

function dataOf(item: KanbanTaskItem): Partial<TaskAspectData> {
  return item.aspect.data as Partial<TaskAspectData>;
}

// ── Component ─────────────────────────────────────────────────────────────────

export function TasksView({ toolInstanceId }: { toolInstanceId?: string }): React.ReactElement {
  const [tasks, setTasks] = useState<KanbanTaskItem[]>([]);
  const [columns, setColumns] = useState<KanbanColumn[]>(DEFAULT_COLUMNS);
  const [activeTask, setActiveTask] = useState<KanbanTaskItem | null>(null);
  const [newTaskTitle, setNewTaskTitle] = useState('');
  const [filters, setFilters] = useState<KanbanFilterState>(DEFAULT_FILTERS);
  const [newColName, setNewColName] = useState('');
  /** The column being deleted, and where its tasks go. */
  const [deleting, setDeleting] = useState<{ id: string; target: string } | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor),
  );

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

  const filteredTasks = useMemo(() => {
    let result = tasks;
    if (filters.search) {
      const q = filters.search.toLowerCase();
      result = result.filter(
        (t) =>
          t.core.title.toLowerCase().includes(q) ||
          t.core.description.toLowerCase().includes(q),
      );
    }
    if (filters.priority) {
      result = result.filter((t) => dataOf(t).priority === filters.priority);
    }
    if (filters.assignee) {
      result = result.filter((t) => dataOf(t).assigned_to === filters.assignee);
    }
    if (filters.labelId) {
      result = result.filter((t) =>
        (dataOf(t).labels ?? []).some((l) => l.id === filters.labelId),
      );
    }
    return result;
  }, [tasks, filters]);

  // ── Load ──────────────────────────────────────────────────────────────────

  const reloadColumns = useCallback(() => {
    void loadColumns(toolInstanceId)
      .then(setColumns)
      .catch((err) => console.error('[tasks] columns load failed:', err));
  }, [toolInstanceId]);

  useEffect(() => {
    reloadColumns();
    eventBus.on('sync:applied', reloadColumns);
    return () => eventBus.off('sync:applied', reloadColumns);
  }, [reloadColumns]);

  const loadTasks = useCallback(async () => {
    try {
      const items = await listByAspect('task', { tool_instance_id: toolInstanceId ?? null });
      setTasks(items);
    } catch (err) {
      console.error('[tasks] load failed:', err);
    }
  }, [toolInstanceId]);

  useEffect(() => {
    void loadTasks();
  }, [loadTasks]);

  useEntityEvents(loadTasks, { aspectType: 'task' });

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
      const title = newTaskTitle.trim();
      if (!title) return;
      const colId = columnId ?? columns[0]?.id ?? 'todo';
      try {
        await createEntity({
          core: { title },
          aspects: [
            {
              aspect_type: 'task',
              data: {
                status: 'todo',
                priority: 'medium',
                column_id: colId,
              },
              tool_instance_id: toolInstanceId ?? null,
            },
          ],
        });
        setNewTaskTitle('');
      } catch (err) {
        console.error('[tasks] create failed:', err);
      }
    },
    [newTaskTitle, columns, toolInstanceId],
  );

  // ── Delete ────────────────────────────────────────────────────────────────

  const deleteTask = useCallback(async (id: string) => {
    try {
      await softDeleteEntity(id);
      setTasks((prev) => prev.filter((t) => t.core.id !== id));
    } catch (err) {
      console.error('[tasks] delete failed:', err);
    }
  }, []);

  // ── Columns ──────────────────────────────────────────────────────────────

  const changeColumns = useCallback(
    async (next: KanbanColumn[]) => {
      setColumns(next);
      if (!toolInstanceId) return;
      try {
        await saveColumns(toolInstanceId, next);
      } catch (err) {
        console.error('[tasks] columns save failed:', err);
        reloadColumns();
      }
    },
    [toolInstanceId, reloadColumns],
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
      for (const t of tasks.filter((t) => dataOf(t).column_id === colId)) {
        try {
          await updateAspect(t.aspect.id, { data: { column_id: target } });
        } catch (err) {
          console.error('[tasks] column reassign failed:', err);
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
      const task = tasks.find((t) => t.core.id === event.active.id);
      setActiveTask(task ?? null);
    },
    [tasks],
  );

  const onDragEnd = useCallback(
    (event: DragEndEvent) => {
      setActiveTask(null);
      const { active, over } = event;
      if (!over) return;

      const taskId = active.id as string;
      let newColumnId: string | undefined;

      if (columns.some((c) => c.id === over.id)) {
        newColumnId = over.id as string;
      } else {
        const overTask = tasks.find((t) => t.core.id === over.id);
        if (overTask) newColumnId = dataOf(overTask).column_id;
      }
      // Only real columns are a target.
      if (!newColumnId || !columns.some((c) => c.id === newColumnId)) return;

      const task = tasks.find((t) => t.core.id === taskId);
      if (!task || dataOf(task).column_id === newColumnId) return;

      // Optimistic update
      setTasks((prev) =>
        prev.map((t) =>
          t.core.id === taskId
            ? { ...t, aspect: { ...t.aspect, data: { ...t.aspect.data, column_id: newColumnId } } }
            : t,
        ),
      );
      void updateAspect(task.aspect.id, { data: { column_id: newColumnId } }).catch((err) =>
        console.error('[tasks] drag save failed:', err),
      );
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
    <div className="flex flex-1 flex-col overflow-hidden p-4">
      {/* ── Top bar ───────────────────────────────────────────────── */}
      <div className="mb-4 flex flex-col gap-2">
        <div className="flex gap-2">
          <Input
            value={newTaskTitle}
            onChange={(e) => setNewTaskTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void createTask();
            }}
            placeholder="New task title…"
            className="flex-1"
          />
          <Button onClick={() => void createTask()} disabled={!newTaskTitle.trim()}>
            Add Task
          </Button>
        </div>
        <KanbanFilters
          filters={filters}
          onChange={setFilters}
          allLabels={allLabels}
          allAssignees={allAssignees}
        />
      </div>

      {/* ── Kanban columns ────────────────────────────────────────── */}
      <DndContext
        sensors={sensors}
        collisionDetection={closestCorners}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
      >
        <div className="flex flex-1 gap-4 overflow-x-auto pb-2">
          {shownColumns.map((col) => (
            <KanbanColumnView
              key={col.id}
              column={col}
              tasks={tasksByColumn(col.id)}
              editable={col.id !== WITHOUT_COLUMN.id}
              canRemove={columns.length > 1}
              onRemove={() => askDelete(col.id)}
              onRename={(name) => renameColumn(col.id, name)}
              onMove={(by) => void changeColumns(moveColumn(columns, col.id, by))}
              onOpenTask={openDetail}
              onDeleteTask={deleteTask}
            />
          ))}

          <div className="flex min-w-[200px] flex-col items-center justify-start gap-2 pt-2">
            <Input
              value={newColName}
              onChange={(e) => setNewColName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && addColumn()}
              placeholder="New column…"
              className="h-8 text-xs"
            />
            <Button
              variant="outline"
              size="sm"
              onClick={addColumn}
              disabled={!newColName.trim()}
              className="w-full text-xs"
            >
              + Add Column
            </Button>
          </div>
        </div>

        <DragOverlay>{activeTask ? <KanbanCard item={activeTask} isOverlay /> : null}</DragOverlay>
      </DndContext>

      <Dialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Delete column</DialogTitle>
            <DialogDescription>Where should its tasks go?</DialogDescription>
          </DialogHeader>
          <select
            className="h-9 rounded-md border border-border bg-background px-2 text-sm"
            value={deleting?.target ?? ''}
            onChange={(e) => setDeleting((d) => d && { ...d, target: e.target.value })}
          >
            {columns
              .filter((c) => c.id !== deleting?.id)
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
          </select>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDeleting(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => deleting && void deleteColumn(deleting.id, deleting.target)}
            >
              Delete column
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
  editable: boolean;
  canRemove: boolean;
  onRemove: () => void;
  onRename: (name: string) => void;
  onMove: (by: -1 | 1) => void;
  onOpenTask: (id: string) => void;
  onDeleteTask: (id: string) => void;
}

function KanbanColumnView({
  column,
  tasks,
  editable,
  canRemove,
  onRemove,
  onRename,
  onMove,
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
            title={editable ? 'Double-click to rename' : undefined}
          >
            {column.name}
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
              <button onClick={() => onMove(-1)} className="px-1 text-muted-foreground hover:text-foreground" title="Move left">
                ‹
              </button>
              <button onClick={() => onMove(1)} className="px-1 text-muted-foreground hover:text-foreground" title="Move right">
                ›
              </button>
            </>
          )}
          {editable && canRemove && (
            <button
              onClick={onRemove}
              className="text-muted-foreground hover:text-red-400 transition-colors"
              title="Remove column"
            >
              <svg
                className="h-3.5 w-3.5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
              >
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          )}
        </div>
      </div>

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
              <SortableKanbanCard item={task} onClick={() => onOpenTask(task.core.id)} />
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onDeleteTask(task.core.id);
                }}
                className="absolute right-1 top-1 hidden rounded p-1 text-muted-foreground hover:bg-red-500/10 hover:text-red-500 group-hover/card:block"
                title="Delete entity"
              >
                <svg className="h-3 w-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            </div>
            </EntityRowContextMenu>
          ))}
          {tasks.length === 0 && (
            <div className="flex flex-1 items-center justify-center py-8 text-xs text-muted-foreground">
              Drop tasks here
            </div>
          )}
        </div>
      </SortableContext>
    </div>
  );
}
