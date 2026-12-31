import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import deLocale from '@fullcalendar/core/locales/de';
import { ToolToolbar } from '@/ui/components/ToolToolbar';
import { IconButton } from '@/ui/components/IconButton';
import { reportError } from '@/core/feedback';
import { applyFilters, useFilters } from '@/core/filters';
import { usePrefs } from '@/store/prefsStore';
import { t } from '@/i18n';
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
import { getCalendarSources, type CalendarItem, type CalendarSource, type SeriesScope } from '@/registry/capabilities';
import { addDays } from '@/lib/date';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/ui/components/dialog';
import { isPast, logTime, planTask, unplannedTasks } from './planning';
import { Button } from '@/ui/components/button';
import type { AspectType } from '@syncrohws/shared-types';
import { toStored, type EventTimes } from './eventData';

const LOCALES = [deLocale];

// ── Types ─────────────────────────────────────────────────────────────────────

type ViewMode = 'dayGridMonth' | 'timeGridWeek' | 'timeGridDay' | 'listWeek';

type SeriesDialog = {
  item: CalendarItem;
  /** The start of the occurrence before any change. */
  occurrence: Date;
  start: Date;
  end: Date | null;
  allDay: boolean;
  /** Dragged or resized, as opposed to clicked. */
  moved: boolean;
};

/** Which part of a repeating event is meant. */
function SeriesPrompt({
  dialog,
  onClose,
  onChange,
  onRemove,
  onLog,
}: {
  dialog: SeriesDialog | null;
  onClose: () => void;
  onChange: (dialog: SeriesDialog, scope: SeriesScope) => void;
  onRemove: (dialog: SeriesDialog, scope: SeriesScope) => void;
  onLog: (dialog: SeriesDialog) => void;
}): React.ReactElement {
  const [scope, setScope] = useState<SeriesScope>('one');
  const scopes: [SeriesScope, string][] = [
    ['one', t('Only this event')],
    ['following', t('This and all following events')],
    ['all', t('All events of the series')],
  ];
  const past = !!dialog && !dialog.moved && !dialog.allDay && (dialog.end ?? dialog.start) < new Date();
  return (
    <Dialog open={dialog !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{dialog?.item.title}</DialogTitle>
        </DialogHeader>
        <fieldset className="flex flex-col gap-2 text-sm">
          <legend className="mb-1 text-muted-foreground">{t('This event repeats. What do you want to change?')}</legend>
          {scopes.map(([value, label]) => (
            <label key={value} className="flex items-center gap-2">
              <input type="radio" name="series-scope" checked={scope === value} onChange={() => setScope(value)} />
              {label}
            </label>
          ))}
        </fieldset>
        {dialog && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => onChange(dialog, scope)}>
              {dialog.moved ? t('Move') : t('Edit')}
            </Button>
            {!dialog.moved && (
              <Button size="sm" variant="destructive" onClick={() => onRemove(dialog, scope)}>
                {t('Delete')}
              </Button>
            )}
            {past && (
              <Button size="sm" variant="outline" onClick={() => onLog(dialog)}>
                {t('Log this time')}
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={onClose}>
              {t('Cancel')}
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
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
  const [series, setSeries] = useState<SeriesDialog | null>(null);
  const [range, setRange] = useState(initialRange);
  const [currentView, setCurrentView] = useState<ViewMode>('dayGridMonth');
  const loads = useRef(0);
  const [filters, setFilters] = useFilters(toolInstanceId ?? 'calendar');
  const [periodTitle, setPeriodTitle] = useState('');
  const { weekStart, hour12, language } = usePrefs();
  // FullCalendar applies a new object as a changed option, so it has to stay the same.
  const timeFormat = useMemo(() => ({ hour: '2-digit', minute: '2-digit', hour12 }) as const, [hour12]);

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
            reportError(t('Entries from “{{source}}” couldn’t be loaded.', { source: source.label }), err);
            return [];
          }
        }),
    );
    const open = await unplannedTasks().catch((err) => {
      reportError(t("The open tasks couldn't be loaded."), err);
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
        reportError(t("The choice couldn't be saved. Please try again."), err),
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
        reportError(t("The task couldn't be planned. Please try again."), err),
      );
    },
    [toolInstanceId],
  );

  // ── FullCalendar input ────────────────────────────────────────────────────

  const fcEvents: EventInput[] = useMemo(
    () =>
      applyFilters(shown, filters, ({ item }) => ({ text: item.title })).map(({ source, item }) => {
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
    [shown, filters],
  );

  const renderEvent = useCallback((arg: EventContentArg) => {
    const item = arg.event.extendedProps['item'] as CalendarItem | undefined;
    return (
      <span className="flex min-w-0 items-center gap-1 px-1">
        {item?.toggle && (
          <input
            type="checkbox"
            aria-label={t('Done: {{title}}', { title: item.title })}
            checked={!!item.done}
            onClick={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            onChange={() => void item.toggle!().catch((err) => reportError(t("The task couldn't be changed. Please try again."), err))}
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
          core: { title: t('New event'), color: '#2563eb' },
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
        reportError(t("The event couldn't be created. Please try again."), err);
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
    const { start, end, allDay } = clickInfo.event;
    if (item.series && start) {
      setSeries({ item, occurrence: start, start, end, allDay, moved: false });
      return;
    }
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
    if (item.series) {
      // Asked first; until then the entry stays where it was.
      const occurrence = info.oldEvent.start ?? event.start;
      const { start, end, allDay } = event;
      info.revert();
      setSeries({ item, occurrence, start, end, allDay, moved: true });
      return;
    }
    try {
      await source.move(item.id, event.start, event.end, event.allDay);
    } catch (err) {
      info.revert();
      reportError(t("The entry couldn't be moved. Please try again."), err);
    }
  }, []);

  const changeSeries = async (dialog: SeriesDialog, scope: SeriesScope): Promise<void> => {
    setSeries(null);
    const { item, occurrence, start, end, allDay, moved } = dialog;
    // "All events" without a move is just the entry itself.
    if (!moved && scope === 'all') return open(item.entityId, item.aspectType);
    try {
      const id = await item.series!.change(scope, occurrence, start, end, allDay);
      if (!moved) open(id, item.aspectType);
    } catch (err) {
      reportError(t("The entry couldn't be changed. Please try again."), err);
    }
  };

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
    <div className="flex flex-1 flex-col overflow-hidden">
      <ToolToolbar
        instances={{ toolId: 'calendar', instanceId: toolInstanceId }}
        views={{
          value: currentView,
          onChange: (id) => changeView(id as ViewMode),
          options: [
            { id: 'dayGridMonth', label: t('Month') },
            { id: 'timeGridWeek', label: t('Week') },
            { id: 'timeGridDay', label: t('Day') },
            { id: 'listWeek', label: t('Agenda') },
          ],
        }}
        filters={{ value: filters, onChange: setFilters, text: true }}
        primaryAction={{ label: t('Event'), onClick: () => void quickCreate(toStored(new Date(), null, false)) }}
      >
        <div className="flex items-center gap-1">
          <IconButton label={t('Previous period')} onClick={goPrev}>
            <ChevronLeft className="h-4 w-4" aria-hidden />
          </IconButton>
          <Button variant="outline" size="sm" onClick={goToday} className="h-8 px-3">
            {t('Today')}
          </Button>
          <IconButton label={t('Next period')} onClick={goNext}>
            <ChevronRight className="h-4 w-4" aria-hidden />
          </IconButton>
          <span className="ml-2 text-sm font-medium" aria-live="polite">{periodTitle}</span>
        </div>
      </ToolToolbar>

      <div className="flex min-h-0 flex-1 flex-col p-4">
      <div className="mb-2 flex flex-wrap gap-3 text-xs" role="group" aria-label={t('Shown in this calendar')}>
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
        <p className="text-xs font-medium text-muted-foreground">{t('Open tasks')}</p>
        <p className="mb-1 text-xs text-muted-foreground">{t('Drag into the calendar to plan time.')}</p>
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
          datesSet={(info) => {
            setRange((range) =>
              range.from.getTime() === info.start.getTime() && range.to.getTime() === info.end.getTime()
                ? range
                : { from: info.start, to: info.end },
            );
            setPeriodTitle(info.view.title);
          }}
          firstDay={weekStart}
          weekNumbers
          weekNumberCalculation="ISO"
          locales={LOCALES}
          locale={language === 'de' ? 'de' : 'en'}
          selectable
          // Events can be reached with Tab and opened with Enter.
          eventInteractive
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
          eventTimeFormat={timeFormat}
          slotLabelFormat={timeFormat}
        />
      </div>
      </div>

      </div>

      <SeriesPrompt
        key={series ? `${series.item.id}-${series.occurrence.getTime()}` : 'none'}
        dialog={series}
        onClose={() => setSeries(null)}
        onChange={(dialog, scope) => void changeSeries(dialog, scope)}
        onRemove={(dialog, scope) => {
          setSeries(null);
          void dialog.item
            .series!.remove(scope, dialog.occurrence)
            .catch((err) => reportError(t("The entry couldn't be deleted. Please try again."), err));
        }}
        onLog={(dialog) => {
          setSeries(null);
          void logTime({
            entityId: dialog.item.entityId,
            title: dialog.item.title,
            start: dialog.start,
            end: dialog.end ?? new Date(dialog.start.getTime() + 3_600_000),
          }).catch((err) => reportError(t("The time couldn't be logged. Please try again."), err));
        }}
      />

      <Dialog open={past !== null} onOpenChange={(o) => !o && setPast(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{past?.title}</DialogTitle>
          </DialogHeader>
          <div className="flex gap-2">
            <Button
              size="sm"
              onClick={() => {
                if (past) void logTime(past).catch((err) => reportError(t("The time couldn't be logged. Please try again."), err));
                setPast(null);
              }}
            >
              {t('Log this time')}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                if (past) open(past.entityId, past.aspectType);
                setPast(null);
              }}
            >
              {t('Open')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
