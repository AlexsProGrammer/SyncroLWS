/**
 * What a tool offers to the rest of the app. Each module may ship a
 * `capabilities.ts`; nothing else has to change. See `docs/tool-interface.md`.
 */
import { t } from '@/i18n';
import { reportError } from '@/core/feedback';
import type { LucideIcon } from 'lucide-react';
import type { AspectType, HybridEntity } from '@syncrohws/shared-types';
import { eventBus } from '@/core/events';
import type { WorkspaceHandle } from '@/core/db';

export interface CreateContext {
  projectId?: string;
  toolInstanceId?: string;
}

export interface QuickCreator {
  label: string;
  /** The kind of entry it makes, for pages that show one kind. */
  aspectType?: AspectType;
  /** Returns the id of the new entry. */
  create(text: string, ctx: CreateContext): Promise<string>;
}

export interface EntityAction {
  /** Two tools with the same id offer the same action; it is shown once. */
  id: string;
  label: string;
  icon: LucideIcon;
  appliesTo(entity: HybridEntity): boolean;
  run(entity: HybridEntity): Promise<void>;
}

/** Only this occurrence, this and all later ones, or the whole series. */
export type SeriesScope = 'one' | 'following' | 'all';

export interface CalendarItem {
  /** Unique within its source. */
  id: string;
  entityId: string;
  aspectType: AspectType;
  title: string;
  start: string;
  end?: string;
  allDay: boolean;
  color?: string;
  movable?: boolean;
  done?: boolean;
  /** Tick off (or reopen) from the calendar. */
  toggle?(): Promise<void>;
  /** For repeating entries: what happens to one occurrence or the rest. */
  series?: {
    /** Returns the id of the entry that now holds the occurrence. */
    change(scope: SeriesScope, occurrence: Date, start: Date, end: Date | null, allDay: boolean): Promise<string>;
    remove(scope: SeriesScope, occurrence: Date): Promise<void>;
  };
  /** Further FullCalendar event fields, e.g. a recurrence rule. */
  extra?: Record<string, unknown>;
}

export interface CalendarSource {
  id: string;
  label: string;
  color: string;
  /** Shown in a calendar that has not chosen yet. */
  defaultOn?: boolean;
  list(from: Date, to: Date, ctx?: CreateContext): Promise<CalendarItem[]>;
  move?(id: string, start: Date, end: Date | null, allDay: boolean): Promise<void>;
}

export interface TodayItem {
  id: string;
  /** Heading, and the place of the section on the page. */
  section: string;
  order: number;
  title: string;
  subtitle?: string;
  entityId?: string;
  aspectType?: AspectType;
  done?: boolean;
  toggle?(): Promise<void>;
}

export interface MetricSource {
  id: string;
  label: string;
  /** What the values are, e.g. "Hours". */
  unit: string;
  list(): Promise<{ x: string; y: number }[]>;
}

export interface Reminder {
  /** Unique per occurrence: the same key is only shown once. */
  key: string;
  /** Time in milliseconds. */
  at: number;
  title: string;
  body?: string;
}

export interface ToolCapabilities {
  /** Reminders that fire between the two moments, in the given workspace. */
  reminders?(from: Date, to: Date, ws: WorkspaceHandle): Promise<Reminder[]>;

  quickCreate?: QuickCreator;
  actions?: EntityAction[];
  calendarSource?: CalendarSource | CalendarSource[];
  todayItems?(day: string): Promise<TodayItem[]>;
  metrics?: MetricSource[];
}

// ── Loading ───────────────────────────────────────────────────────────────────

type CapabilityFile = { capabilities?: ToolCapabilities };

const files = import.meta.glob<CapabilityFile>('../modules/*/capabilities.ts', { eager: true });
const tools = new Map<string, ToolCapabilities>();
let loaded = false;

export function registerCapabilities(toolId: string, capabilities: ToolCapabilities): void {
  tools.set(toolId, capabilities);
}

export function unregisterCapabilities(toolId: string): void {
  tools.delete(toolId);
}

/** `…/modules/<folder>/capabilities.ts` → one tool. */
export function loadCapabilities(from: Record<string, CapabilityFile> = files): void {
  for (const [path, file] of Object.entries(from)) {
    const folder = /modules\/([^/]+)\/capabilities\.ts$/.exec(path)?.[1];
    if (folder && file.capabilities) registerCapabilities(folder, file.capabilities);
  }
}

function all(): [string, ToolCapabilities][] {
  if (!loaded) {
    loaded = true;
    loadCapabilities();
  }
  return [...tools];
}

/** Ask every tool; one that fails is logged and left out. */
function collect<T>(what: string, take: (c: ToolCapabilities) => T[]): T[] {
  return all().flatMap(([id, capabilities]) => {
    try {
      return take(capabilities);
    } catch (err) {
      reportError(t('An action of a tool failed'), err);
      return [];
    }
  });
}

export function getActions(entity: HybridEntity): EntityAction[] {
  const found = collect('actions', (c) => (c.actions ?? []).filter((a) => a.appliesTo(entity)));
  return [...new Map(found.map((a) => [a.id, a])).values()];
}

export async function runAction(action: EntityAction, entity: HybridEntity): Promise<void> {
  try {
    await action.run(entity);
  } catch (err) {
    eventBus.emit('notification:show', {
      title: `${action.label} failed`,
      body: err instanceof Error ? err.message : String(err),
      type: 'error',
    });
  }
}

export const getCalendarSources = (): CalendarSource[] =>
  collect('calendar source', (c) => [c.calendarSource ?? []].flat());

export const getQuickCreators = (): (QuickCreator & { toolId: string })[] =>
  all().flatMap(([toolId, c]) => (c.quickCreate ? [{ ...c.quickCreate, toolId }] : []));

export const getMetrics = (): MetricSource[] => collect('metrics', (c) => c.metrics ?? []);

export async function getReminders(from: Date, to: Date, ws: WorkspaceHandle): Promise<Reminder[]> {
  const results = await Promise.all(
    all().map(async ([id, c]) => {
      try {
        return (await c.reminders?.(from, to, ws)) ?? [];
      } catch (err) {
        console.warn(`[reminders] ${id}:`, err);
        return [];
      }
    }),
  );
  return results.flat();
}

/** The sections of the Today page. A failing tool only loses its own. */
export async function getTodayItems(day: string): Promise<TodayItem[]> {
  const results = await Promise.all(
    all().map(async ([id, c]) => {
      try {
        return (await c.todayItems?.(day)) ?? [];
      } catch (err) {
        reportError(t('A tool could not list its items for today'), err);
        return [];
      }
    }),
  );
  return results.flat().sort((a, b) => a.order - b.order);
}
