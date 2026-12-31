import React from 'react';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { AlertCircle, CalendarClock, CheckSquare, Clock } from 'lucide-react';
import { cn } from '@/lib/utils';
import { t } from '@/i18n';
import { formatDate, formatTime } from '@/i18n/format';
import { formatHours } from '@/lib/duration';
import { ProjectChip } from '@/ui/components/ProjectPicker';
import type { EntityCore, EntityAspect, TaskAspectData } from '@syncrohws/shared-types';

// ── Types ─────────────────────────────────────────────────────────────────────

export interface KanbanTaskItem {
  core: EntityCore;
  aspect: EntityAspect;
}

/** What the board knows about a card from other tools. */
export interface CardFacts {
  projectId: string | null;
  projectName?: string;
  /** Tracked time, with subtasks. */
  seconds: number;
  /** Start of the time block in a calendar. */
  planned?: string;
}

interface KanbanCardProps {
  item: KanbanTaskItem;
  isOverlay?: boolean;
  onClick?: () => void;
  facts?: CardFacts;
}

const PRIORITY_COLORS: Record<string, string> = {
  low: 'bg-slate-500/20 text-slate-700 dark:text-slate-300',
  medium: 'bg-blue-500/20 text-blue-700 dark:text-blue-300',
  high: 'bg-orange-500/20 text-orange-800 dark:text-orange-300',
  urgent: 'bg-red-500/20 text-red-700 dark:text-red-300',
};

const priorityName = (priority: string): string =>
  ({ low: t('Low'), medium: t('Medium'), high: t('High'), urgent: t('Urgent') })[priority] ?? priority;

// ── Card ──────────────────────────────────────────────────────────────────────

export function KanbanCard({ item, isOverlay, onClick, facts }: KanbanCardProps): React.ReactElement {
  const { core } = item;
  const data = item.aspect.data as Partial<TaskAspectData>;
  const checkedCount = data.checklist?.filter((c) => c.checked).length ?? 0;
  const totalChecklist = data.checklist?.length ?? 0;
  const labels = data.labels ?? [];

  return (
    <div
      onClick={onClick}
      onKeyDown={(e) => e.key === 'Enter' && onClick?.()}
      className={cn(
        'group cursor-pointer rounded-lg border bg-card p-3 shadow-sm transition-shadow hover:shadow-md',
        isOverlay && 'rotate-2 shadow-lg',
      )}
      style={{ borderLeft: `3px solid ${core.color}` }}
    >
      {labels.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-1">
          {labels.map((label) => (
            <span
              key={label.id}
              className="rounded-full px-2 py-0.5 text-[10px] font-medium text-white"
              style={{ backgroundColor: label.color }}
            >
              {label.name}
            </span>
          ))}
        </div>
      )}

      <p className="text-sm font-medium leading-snug text-foreground">
        {core.title || t('Untitled task')}
      </p>

      {core.description && (
        <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{core.description}</p>
      )}

      <div className="mt-2 flex flex-wrap items-center gap-2">
        <span
          className={cn(
            'rounded px-1.5 py-0.5 text-[10px] font-medium',
            PRIORITY_COLORS[data.priority ?? 'medium'] ?? PRIORITY_COLORS.medium,
          )}
        >
          {priorityName(data.priority ?? 'medium')}
        </span>

        {data.due_date && (
          <span
            className={cn(
              'text-[10px]',
              new Date(data.due_date) < new Date()
                ? 'font-semibold text-red-700 dark:text-red-400'
                : 'text-muted-foreground',
            )}
          >
            {new Date(data.due_date) < new Date() && <AlertCircle className="mr-1 inline h-3 w-3" aria-label={t('Overdue')} />}
            {formatDate(data.due_date)}
          </span>
        )}

        {facts && !isOverlay && (
          <ProjectChip entityId={core.id} projectId={facts.projectId} name={facts.projectName} />
        )}
        {!!facts?.seconds && (
          <span className="text-[10px] text-muted-foreground" title={t('Tracked time')}>
            <Clock className="mr-1 inline h-3 w-3" aria-hidden />
            {formatHours(facts.seconds)}
          </span>
        )}
        {facts?.planned && (
          <span className="text-[10px] text-muted-foreground" title={t('Planned in the calendar')}>
            <CalendarClock className="mr-1 inline h-3 w-3" aria-hidden />
            {formatDate(facts.planned, { weekday: 'short' })} {formatTime(facts.planned)}
          </span>
        )}

        {totalChecklist > 0 && (
          <span className="flex items-center gap-1 text-[10px] text-muted-foreground">
            <CheckSquare className="h-3 w-3" aria-hidden />
            {checkedCount}/{totalChecklist}
          </span>
        )}

        {data.assigned_to && (
          <span className="ml-auto rounded-full bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
            {data.assigned_to}
          </span>
        )}
      </div>

      {totalChecklist > 0 && (
        <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-muted">
          <div
            className="h-full rounded-full bg-primary transition-all"
            style={{ width: `${(checkedCount / totalChecklist) * 100}%` }}
          />
        </div>
      )}

      {core.tags.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1">
          {core.tags.map((tag) => (
            <span key={tag} className="text-xs text-primary">#{tag}</span>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Sortable wrapper ──────────────────────────────────────────────────────────

interface SortableKanbanCardProps {
  item: KanbanTaskItem;
  onClick?: () => void;
  facts?: CardFacts;
}

export function SortableKanbanCard({ item, onClick, facts }: SortableKanbanCardProps): React.ReactElement {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: item.core.id,
  });
  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.4 : 1,
  };
  return (
    <div ref={setNodeRef} style={style} {...attributes} {...listeners}>
      <KanbanCard item={item} onClick={onClick} facts={facts} />
    </div>
  );
}
