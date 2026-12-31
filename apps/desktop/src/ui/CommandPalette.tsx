import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Command } from 'cmdk';
import { Clock, BarChart2, Tag } from 'lucide-react';
import { eventBus } from '@/core/events';
import { ftsSearch } from '@/core/db';
import { Snippet } from '@/ui/components/Snippet';
import { addDays, startOfLocalDay } from '@/lib/date';
import { getToolByEntityType, getAllAspectPlugins } from '@/registry/ToolRegistry';
import { getEntities, getEntity } from '@/core/entityStore';
import type { AspectType, BaseEntity, HybridEntity } from '@syncrohws/shared-types';
import { getBucketSummary, getProjectTotals } from '@/core/time/metrics';
import { Dialog, DialogContent, DialogTitle } from '@/ui/components/dialog';
import { getActions, getQuickCreators, runAction } from '@/registry/capabilities';
import { useWorkspaceStore } from '@/store/workspaceStore';
import { useTimerStore } from '@/store/timerStore';
import { useNav } from '@/store/navStore';
import { run, reportError } from '@/core/feedback';
import { createFromText } from '@/ui/shell/QuickCreate';
import { useShortcutHelp } from '@/ui/ShortcutHelp';
import { t } from '@/i18n';
import { aspectLabel } from '@/i18n/labels';

const SEARCH_DELAY_MS = 150;
const HEADING = 'mb-1 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wider [&_[cmdk-group-heading]]:text-muted-foreground';
const ITEM = 'flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-sm hover:bg-accent aria-selected:bg-accent';

interface SearchResult {
  entity: HybridEntity;
  primaryAspectType: AspectType | 'general';
  title: string;
  subtitle?: string;
  snippet: string | null;
}

interface AnalyticsCard {
  id: string;
  label: string;
  value: string;
  sub?: string;
  icon: React.ComponentType<{ className?: string }>;
}

export function CommandPalette(): React.ReactElement {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResult[]>([]);
  // Phase D — track current entity in detail sheet for "Add aspect" commands.
  const [currentEntityId, setCurrentEntityId] = useState<string | null>(null);
  const [currentEntityTypes, setCurrentEntityTypes] = useState<string[]>([]);
  const [currentEntityTitle, setCurrentEntityTitle] = useState<string>('');
  const [analyticsCards, setAnalyticsCards] = useState<AnalyticsCard[]>([]);

  // Open / close via Event Bus
  useEffect(() => {
    const show = (): void => setOpen(true);
    const hide = (): void => setOpen(false);
    eventBus.on('nav:open-command-palette', show);
    eventBus.on('nav:close-command-palette', hide);
    return () => {
      eventBus.off('nav:open-command-palette', show);
      eventBus.off('nav:close-command-palette', hide);
    };
  }, []);

  // Phase D — remember the most-recently-opened entity (for promote commands).
  useEffect(() => {
    const onSheet = ({ id }: { id: string }): void => {
      void getEntity(id).then((h) => {
        if (!h) return;
        setCurrentEntityId(h.core.id);
        setCurrentEntityTitle(h.core.title || t('Untitled'));
        setCurrent(h);
        setCurrentEntityTypes(h.aspects.map((a) => a.aspect_type));
      });
    };
    eventBus.on('nav:open-detail-sheet', onSheet);
    return () => {
      eventBus.off('nav:open-detail-sheet', onSheet);
    };
  }, []);

  const close = (): void => {
    setOpen(false);
    setQuery('');
  };
  /** Close first, so that what the command opens keeps the focus. */
  const perform = (command: () => void): void => {
    close();
    setTimeout(command, 0);
  };
  const workspaces = useWorkspaceStore((s) => s.workspaces);
  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const tools = useWorkspaceStore((s) => s.workspaceTools);
  const running = useTimerStore((s) => s.running);
  const [current, setCurrent] = useState<HybridEntity | null>(null);

  /** Only the answer to the newest search is shown. */
  const latest = useRef(0);

  const search = useCallback(async (q: string): Promise<void> => {
    const seq = ++latest.current;
    const trimmed = q.trim();
    // `>` asks for actions only.
    if (!trimmed || trimmed.startsWith('>')) {
      setResults([]);
      setAnalyticsCards([]);
      return;
    }

    // Phase 5 — Analytics token router: intercept :time and :stats prefixes
    if (trimmed.startsWith(':time') || trimmed.startsWith(':stats')) {
      setResults([]);
      try {
        const from = addDays(startOfLocalDay(), -29).toISOString();
        if (trimmed.startsWith(':time')) {
          const buckets = await getBucketSummary(from);
          const totalSec = buckets.reduce((s, b) => s + b.total_seconds, 0);
          const cards: AnalyticsCard[] = [
            {
              id: 'ti-total',
              label: t('Total hours (30 days)'),
              value: `${(totalSec / 3600).toFixed(1)} h`,
              sub: t('{{count}} sessions in all categories', { count: buckets.reduce((s, b) => s + b.entry_count, 0) }),
              icon: Clock,
            },
            ...buckets.map((b) => {
              const raw = b.bucket.replace('bucket:', '').replace(/_/g, ' ');
              const label = raw.charAt(0).toUpperCase() + raw.slice(1);
              return {
                id: `ti-${b.bucket}`,
                label,
                value: `${(b.total_seconds / 3600).toFixed(1)} h`,
                sub: t('{{count}} sessions', { count: b.entry_count }),
                icon: Tag,
              } satisfies AnalyticsCard;
            }),
          ];
          if (seq === latest.current) setAnalyticsCards(cards);
        } else {
          const projects = await getProjectTotals(from);
          const totalSec = projects.reduce((s, p) => s + p.total_seconds, 0);
          const cards: AnalyticsCard[] = [
            {
              id: 'st-total',
              label: t('Total hours (30 days)'),
              value: `${(totalSec / 3600).toFixed(1)} h`,
              sub: t('{{count}} projects tracked', { count: projects.length }),
              icon: BarChart2,
            },
            ...projects.slice(0, 8).map((p) => ({
              id: `st-${p.project}`,
              label: p.project || t('(No project)'),
              value: `${(p.total_seconds / 3600).toFixed(1)} h`,
              sub: t('{{count}} sessions · {{percent}}% billable', { count: p.entry_count, percent: (p.billable_ratio * 100).toFixed(0) }),
              icon: BarChart2,
            } satisfies AnalyticsCard)),
          ];
          if (seq === latest.current) setAnalyticsCards(cards);
        }
      } catch (err) {
        reportError(t("The numbers couldn't be loaded. Please try again."), err);
      }
      return;
    }

    setAnalyticsCards([]);
    try {
      const matches = await ftsSearch(q);
      if (seq !== latest.current) return;
      if (!matches.length) {
        setResults([]);
        return;
      }
      // Phase G.3: hydrate via entityStore and pass the HybridEntity directly
      // to tool helpers — no more synthesized payload shim.
      const snippets = new Map(matches.map((m) => [m.id, m.snippet]));
      const hydrated = await getEntities(matches.map((m) => m.id));
      if (seq !== latest.current) return;
      const mapped: SearchResult[] = hydrated.map((h) => {
          const primary = h.aspects[0];
          const aspectType: AspectType | 'general' = primary?.aspect_type ?? 'general';
          const tool = getToolByEntityType(aspectType);
          const title =
            (h.core.title && h.core.title.trim()) ||
            tool?.getEntityTitle?.(h) ||
            h.core.id;
          const subtitle =
            (h.core.description && h.core.description.trim()) ||
            tool?.getEntitySubtitle?.(h) ||
            undefined;
          return { entity: h, primaryAspectType: aspectType, title, subtitle, snippet: snippets.get(h.core.id) ?? null };
        });
      setResults(mapped);
    } catch (err) {
      reportError(t("The search didn't work. Please try again."), err);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => void search(query), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [query, search]);

  if (!open) return <></>;

  const actionsOnly = query.startsWith('>');
  const needle = query.replace(/^>/, '').trim().toLocaleLowerCase();
  const matches = (label: string): boolean => !needle || label.toLocaleLowerCase().includes(needle);
  const special = query.startsWith(':');

  type Item = { id: string; label: string; run: () => void };
  const actions: Item[] = [
    ...getQuickCreators().map((c) => ({
      id: `new-${c.toolId}`,
      label: t('New {{kind}}', { kind: c.label }),
      run: () => void createFromText(c),
    })),
    running
      ? { id: 'timer-stop', label: t('Stop timer'), run: () => void run(() => useTimerStore.getState().stop(), { error: t("The timer couldn't be stopped. Please try again.") }) }
      : { id: 'timer-start', label: t('Start timer'), run: () => void run(() => useTimerStore.getState().start({}), { error: t("The timer couldn't be started. Please try again.") }) },
    ...(current
      ? [
          ...getActions(current).map((a) => ({
            id: `entry-${a.id}`,
            label: `${a.label}: ${currentEntityTitle}`,
            run: () => void runAction(a, current),
          })),
          ...getAllAspectPlugins()
            .filter((p) => !currentEntityTypes.includes(p.type))
            .map((p) => ({
              id: `add-${p.type}`,
              label: t('Add {{kind}} to “{{title}}”', { kind: aspectLabel(p.type), title: currentEntityTitle }),
              run: () =>
                eventBus.emit('nav:add-aspect', {
                  entityId: currentEntityId!,
                  existingTypes: currentEntityTypes,
                  initialType: p.type as AspectType,
                }),
            })),
        ]
      : []),
    { id: 'shortcuts', label: t('Show keyboard shortcuts'), run: () => useShortcutHelp.setState({ open: true }) },
  ];
  const views: Item[] = [
    { id: 'today', label: t('Today') },
    ...tools.map((w) => ({ id: w.id, label: w.name })),
    { id: 'search', label: t('Search & Tags') },
    { id: 'trash', label: t('Trash') },
    { id: 'settings', label: t('Settings') },
  ].map((v) => ({ id: `view-${v.id}`, label: t('Go to {{name}}', { name: v.label }), run: () => useNav.getState().go(v.id) }));
  const switches: Item[] = workspaces
    .filter((w) => w.id !== activeWorkspaceId)
    .map((w) => ({
      id: `workspace-${w.id}`,
      label: t('Switch to workspace {{name}}', { name: w.name }),
      run: () => void useWorkspaceStore.getState().switchWorkspace(w.id),
    }));

  const group = (heading: string, items: Item[]) => {
    const shown = items.filter((i) => matches(i.label));
    if (shown.length === 0 || special) return null;
    return (
      <Command.Group heading={heading} className={HEADING}>
        {shown.map((item) => (
          <Command.Item key={item.id} value={item.id} onSelect={() => perform(item.run)} className={ITEM}>
            {item.label}
          </Command.Item>
        ))}
      </Command.Group>
    );
  };

  return (
    <Dialog open onOpenChange={(next) => !next && close()}>
      <DialogContent className="top-24 max-w-2xl translate-y-0 overflow-hidden bg-popover p-0" hideClose>
        <DialogTitle className="sr-only">{t('Command palette')}</DialogTitle>
        <Command shouldFilter={false} label={t('Command palette')}>
          <Command.Input
            value={query}
            onValueChange={setQuery}
            placeholder={t('Search notes, tasks, events… or type a command')}
            className="w-full border-b border-border bg-transparent px-4 py-3 text-sm outline-none placeholder:text-muted-foreground"
            autoFocus
          />
          <Command.List className="max-h-96 overflow-y-auto p-2">
            {!query && (
              <p className="px-3 pb-2 text-xs text-muted-foreground">
                {t('Type to search entries. “>” shows actions only, “:time” and “:stats” show your tracked hours.')}
              </p>
            )}
          {/* Phase 5 — Analytics overlay for :time and :stats prefixes */}
          {analyticsCards.length > 0 && (
            <Command.Group
              heading={t('Time insights')}
              className={HEADING}
            >
              {analyticsCards.map((card) => {
                const CardIcon = card.icon;
                return (
                  <Command.Item
                    key={card.id}
                    value={card.id}
                    onSelect={() => { setOpen(false); setQuery(''); }}
                    className={ITEM}
                  >
                    <CardIcon className="h-4 w-4 shrink-0 text-muted-foreground" />
                    <div className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate">{card.label}</span>
                      {card.sub && (
                        <span className="truncate text-xs text-muted-foreground">{card.sub}</span>
                      )}
                    </div>
                    <span className="shrink-0 font-mono text-sm font-semibold tabular-nums">
                      {card.value}
                    </span>
                  </Command.Item>
                );
              })}
            </Command.Group>
          )}
          {results.length === 0 && needle && !actionsOnly && !special && analyticsCards.length === 0 && (
            <p className="py-2 text-center text-sm text-muted-foreground">{t('No entries match “{{query}}”.', { query })}</p>
          )}
          {results.length > 0 && !actionsOnly && (
          <Command.Group heading={t('Entries')} className={HEADING}>
          {results.map((r) => {
            const tool = getToolByEntityType(r.primaryAspectType);
            const ToolIcon = tool?.icon;
            const id = r.entity.core.id;
            const navType = r.primaryAspectType as BaseEntity['type'];

            // Allow module to provide a full custom render
            if (tool?.renderSearchResult) {
              return (
                <Command.Item
                  key={id}
                  value={id}
                  onSelect={() => {
                    eventBus.emit('nav:open-entity', { id, type: navType });
                    setOpen(false);
                    setQuery('');
                  }}
                  className={ITEM}
                >
                  {tool.renderSearchResult(r.entity)}
                </Command.Item>
              );
            }

            return (
              <Command.Item
                key={id}
                value={id}
                onSelect={() => {
                  eventBus.emit('nav:open-entity', { id, type: navType });
                  close();
                }}
                className={ITEM}
              >
                {ToolIcon ? (
                  <ToolIcon className="h-4 w-4 shrink-0 text-muted-foreground" />
                ) : (
                  <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-xs font-medium text-muted-foreground">
                    {r.primaryAspectType}
                  </span>
                )}
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate">{r.title}</span>
                  {r.snippet ? (
                    <Snippet text={r.snippet} />
                  ) : (
                    r.subtitle && (
                      <span className="truncate text-xs text-muted-foreground">{r.subtitle}</span>
                    )
                  )}
                </div>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {aspectLabel(r.primaryAspectType)}
                </span>
              </Command.Item>
            );
          })}
          </Command.Group>
          )}
          {group(t('Actions'), actions)}
          {!actionsOnly && group(t('Open tool'), views)}
          {!actionsOnly && group(t('Switch workspace'), switches)}
        </Command.List>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
