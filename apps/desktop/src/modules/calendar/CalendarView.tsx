import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import FullCalendar from '@fullcalendar/react';
import dayGridPlugin from '@fullcalendar/daygrid';
import timeGridPlugin from '@fullcalendar/timegrid';
import interactionPlugin from '@fullcalendar/interaction';
import listPlugin from '@fullcalendar/list';
import rrulePlugin from '@fullcalendar/rrule';
import type {
  EventInput,
  EventClickArg,
  DateSelectArg,
  EventDropArg,
  EventContentArg,
} from '@fullcalendar/core';
import { Draggable, type DropArg, type EventResizeDoneArg } from '@fullcalendar/interaction';
import { eventBus } from '@/core/events';
import { useEntityEvents } from '@/ui/hooks/useEntityEvents';
import { createEntity } from '@/core/entityStore';
import { getToolConfig, updateToolConfig } from '@/core/toolInstances';
import { getCalendarSources, type CalendarItem, type CalendarSource } from '@/registry/capabilities';
import { addDays } from '@/lib/date';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/ui/components/dialog';
import { isPast, logTime, planTask, unplannedTasks } from './planning';
import { Button } from '@/ui/components/button';
import type { AspectType } from '@syncrohws/shared-types';
import { toStored, type EventTimes } from './eventData';

// ── Types ─────────────────────────────────────────────────────────────────────

type ViewMode = 'dayGridMonth' | 'timeGridWeek' | 'timeGridDay' | 'listWeek';

function showError(title: string, err: unknown): void {
  eventBus.emit('notification:show', {
    title,
    body: err instanceof Error ? err.message : String(err),
    type: 'error',
  });
}

// ── Component ─────────────────────────────────────────────────────────────────

type Shown = { source: CalendarSource; item: CalendarItem };

const shownByDefault = (source: CalendarSource, chosen: Record<string, boolean>) =>
  chosen[source.id] ?? source.defaultOn ?? false;

/** A year around today, until the calendar says what it shows. */
const initialRange = () => ({ from: addDays(new Date(), -183), to: addDays(new Date(), 183) });

export function CalendarView({ toolInstanceId }: { toolInstanceId?: string }): React.ReactElement {
  const calRef = useRef<FullCalendar>(null);
  const sources = useMemo(() => getCalendarSources(), []);
  const [chosen, setChosen] = useState<Record<string, boolean> | null>(null);
  const [shown, setShown] = useState<Shown[]>([]);
  const [tasks, setTasks] = useState<{ id: string; title: string }[]>([]);
  const [past, setPast] = useState<{ entityId: string; aspectType: AspectType; title: string; start: Date; end: Date } | null>(null);
  const [range, setRange] = useState(initialRange);
  const [currentView, setCurrentView] = useState<ViewMode>('dayGridMonth');
  const loads = useRef(0);

  useEffect(() => {
    if (!toolInstanceId) return setChosen({});
    void getToolConfig(toolInstanceId)
      .then((config) => setChosen((config['sources'] as Record<string, boolean> | undefined) ?? {}))
      .catch(() => setChosen({}));
  }, [toolInstanceId]);

  const load = useCallback(async () => {
    if (!chosen) return;
    const mine = ++loads.current;
    const results = await Promise.all(
      sources
        .filter((source) => shownByDefault(source, chosen))
        .map(async (source) => {
          try {
            const items = await source.list(range.from, range.to, { toolInstanceId });
            return items.map((item) => ({ source, item }));
          } catch (err) {
            console.error(`[calendar] source "${source.id}" failed:`, err);
            return [];
          }
        }),
    );
    const open = await unplannedTasks().catch((err) => {
      console.error('[calendar] tasks failed:', err);
      return [];
    });
    if (mine !== loads.current) return;
    setShown(results.flat());
    setTasks(open);
  }, [sources, chosen, range, toolInstanceId]);

  useEffect(() => void load(), [load]);
  useEntityEvents(() => void load());

  const toggleSource = (source: CalendarSource): void => {
    const next = { ...chosen, [source.id]: !shownByDefault(source, chosen ?? {}) };
    setChosen(next);
    if (toolInstanceId) {
      void updateToolConfig(toolInstanceId, { sources: next }).catch((err) =>
        showError('The choice could not be saved', err),
      );
    }
  };

  // Tasks from the side list can be dragged into the calendar.
  const taskList = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (!taskList.current) return;
    const draggable = new Draggable(taskList.current, {
      itemSelector: '[data-task-id]',
      eventData: (el) => ({ title: el.textContent ?? '', create: false }),
    });
    return () => draggable.destroy();
  }, []);

  const handleDrop = useCallback(
    (info: DropArg) => {
      const id = info.draggedEl.dataset['taskId'];
      if (!id) return;
      void planTask(id, info.date, info.allDay, toolInstanceId).catch((err) =>
        showError('The task could not be planned', err),
      );
    },
    [toolInstanceId],
  );

  // ── FullCalendar input ────────────────────────────────────────────────────

  const fcEvents: EventInput[] = useMemo(
    () =>
      shown.map(({ source, item }) => {
        const color = item.color ?? source.color;
        return {
          id: `${source.id}__${item.id}`,
          title: item.title,
          start: item.start,
          end: item.end,
          allDay: item.allDay,
          backgroundColor: color,
          borderColor: color,
          editable: !!source.move && !!item.movable,
          ...item.extra,
          extendedProps: { source, item },
        };
      }),
    [shown],
  );

  const renderEvent = useCallback((arg: EventContentArg) => {
    const item = arg.event.extendedProps['item'] as CalendarItem | undefined;
    return (
      <span className="flex min-w-0 items-center gap-1 px-1">
        {item?.toggle && (
          <input
            type="checkbox"
            aria-label={`Done: ${item.title}`}
            checked={!!item.done}
            onClick={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            onChange={() => void item.toggle!().catch((err) => showError('The task could not be changed', err))}
          />
        )}
        {arg.timeText && <span>{arg.timeText}</span>}
        <span className={`truncate ${item?.done ? 'line-through opacity-60' : ''}`}>{arg.event.title}</span>
      </span>
    );
  }, []);

  // ── Quick create ──────────────────────────────────────────────────────────

  const quickCreate = useCallback(
    async (times: EventTimes) => {
      try {
        const created = await createEntity({
          core: { title: 'New event', color: '#3b82f6' },
          aspects: [
            {
              aspect_type: 'calendar_event',
              data: { ...times },
              tool_instance_id: toolInstanceId ?? null,
            },
          ],
        });
        eventBus.emit('nav:open-detail-sheet', {
          id: created.core.id,
          initialAspectType: 'calendar_event',
        });
      } catch (err) {
        console.error('[calendar] create failed:', err);
        showError('The event could not be created', err);
      }
    },
    [toolInstanceId],
  );

  // ── FullCalendar callbacks ────────────────────────────────────────────────

  const handleDateSelect = useCallback(
    (selectInfo: DateSelectArg) => {
      void quickCreate(toStored(selectInfo.start, selectInfo.end, selectInfo.allDay));
      selectInfo.view.calendar.unselect();
    },
    [quickCreate],
  );

  const open = (entityId: string, aspectType: AspectType): void =>
    eventBus.emit('nav:open-detail-sheet', { id: entityId, initialAspectType: aspectType });

  const handleEventClick = useCallback((clickInfo: EventClickArg) => {
    const item = clickInfo.event.extendedProps['item'] as CalendarItem;
    const { start, end } = clickInfo.event;
    if (start && isPast({ ...item, start: start.toISOString(), end: (end ?? start).toISOString() })) {
      setPast({
        entityId: item.entityId,
        aspectType: item.aspectType,
        title: item.title,
        start,
        end: end ?? new Date(start.getTime() + 3_600_000),
      });
      return;
    }
    open(item.entityId, item.aspectType);
  }, []);

  /** Drop and resize. On any failure the entry goes back to where it was. */
  const saveMove = useCallback(async (info: EventDropArg | EventResizeDoneArg) => {
    const { event } = info;
    const source = event.extendedProps['source'] as CalendarSource | undefined;
    const item = event.extendedProps['item'] as CalendarItem | undefined;
    if (!source?.move || !item || !event.start) {
      info.revert();
      return;
    }
    try {
      await source.move(item.id, event.start, event.end, event.allDay);
    } catch (err) {
      console.error('[calendar] save failed:', err);
      info.revert();
      showError('The entry could not be moved', err);
    }
  }, []);

  const handleEventDrop = useCallback((info: EventDropArg) => void saveMove(info), [saveMove]);
  const handleEventResize = useCallback(
    (info: EventResizeDoneArg) => void saveMove(info),
    [saveMove],
  );

  // ── View navigation ──────────────────────────────────────────────────────

  const changeView = useCallback((view: ViewMode) => {
    setCurrentView(view);
    calRef.current?.getApi().changeView(view);
  }, []);
  const goToday = useCallback(() => calRef.current?.getApi().today(), []);
  const goPrev = useCallback(() => calRef.current?.getApi().prev(), []);
  const goNext = useCallback(() => calRef.current?.getApi().next(), []);

  return (
    <div className="flex flex-1 flex-col overflow-hidden p-4">
      {/* ── Toolbar ────────────────────────────────────────────────── */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <Button variant="outline" size="sm" onClick={goPrev} className="h-8 px-2">
            <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
              <polyline points="15,18 9,12 15,6" />
            </svg>
          </Button>
          <Button variant="outline" size="sm" onClick={goToday} className="h-8 px-3 text-xs">
            Today
          </Button>
          <Button variant="outline" size="sm" onClick={goNext} className="h-8 px-2">
            <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
              <polyline points="9,18 15,12 9,6" />
            </svg>
          </Button>
        </div>

        <div className="flex items-center gap-1">
          {(
            [
              ['dayGridMonth', 'Month'],
              ['timeGridWeek', 'Week'],
              ['timeGridDay', 'Day'],
              ['listWeek', 'Agenda'],
            ] as const
          ).map(([view, label]) => (
            <Button
              key={view}
              variant={currentView === view ? 'default' : 'outline'}
              size="sm"
              onClick={() => changeView(view)}
              className="h-8 px-3 text-xs"
            >
              {label}
            </Button>
          ))}
        </div>

        <Button
          size="sm"
          onClick={() => {
            void quickCreate(toStored(new Date(), null, false));
          }}
          className="h-8"
        >
          + New Event
        </Button>
      </div>

      <div className="mb-2 flex flex-wrap gap-3 text-xs" role="group" aria-label="Shown in this calendar">
        {sources.map((source) => (
          <label key={source.id} className="flex items-center gap-1">
            <input
              type="checkbox"
              checked={shownByDefault(source, chosen ?? {})}
              onChange={() => toggleSource(source)}
              style={{ accentColor: source.color }}
            />
            <span aria-hidden className="h-2 w-2 rounded-full" style={{ background: source.color }} />
            {source.label}
          </label>
        ))}
      </div>

      {/* ── Calendar ───────────────────────────────────────────────── */}
      <div className="flex min-h-0 flex-1 gap-3">
      <aside className="hidden w-44 shrink-0 flex-col md:flex">
        <p className="text-xs font-medium text-muted-foreground">Open tasks</p>
        <p className="mb-1 text-[10px] text-muted-foreground">Drag into the calendar to plan time.</p>
        <ul ref={taskList} className="flex-1 space-y-1 overflow-y-auto">
          {tasks.map((task) => (
            <li key={task.id} data-task-id={task.id} className="cursor-grab truncate rounded border border-border px-2 py-1 text-xs">
              {task.title}
            </li>
          ))}
        </ul>
      </aside>
      <div className="calendar-wrapper flex-1 overflow-auto">
        <FullCalendar
          ref={calRef}
          plugins={[dayGridPlugin, timeGridPlugin, interactionPlugin, listPlugin, rrulePlugin]}
          initialView={currentView}
          headerToolbar={false}
          events={fcEvents}
          eventContent={renderEvent}
          droppable
          drop={handleDrop}
          datesSet={(info) => setRange({ from: info.start, to: info.end })}
          selectable
          editable
          eventResizableFromStart
          selectMirror
          dayMaxEvents={3}
          nowIndicator
          select={handleDateSelect}
          eventClick={handleEventClick}
          eventDrop={handleEventDrop}
          eventResize={handleEventResize}
          height="100%"
          eventTimeFormat={{
            hour: '2-digit',
            minute: '2-digit',
            meridiem: false,
            hour12: false,
          }}
        />
      </div>
      </div>

      <Dialog open={past !== null} onOpenChange={(o) => !o && setPast(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{past?.title}</DialogTitle>
          </DialogHeader>
          <div className="flex gap-2">
            <Button
              size="sm"
              onClick={() => {
                if (past) void logTime(past).catch((err) => showError('The time could not be logged', err));
                setPast(null);
              }}
            >
              Log this time
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                if (past) open(past.entityId, past.aspectType);
                setPast(null);
              }}
            >
              Open
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
