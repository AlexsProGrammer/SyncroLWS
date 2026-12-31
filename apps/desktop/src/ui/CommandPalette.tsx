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

const SEARCH_DELAY_MS = 150;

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
        setCurrentEntityTitle(h.core.title || 'Untitled');
        setCurrentEntityTypes(h.aspects.map((a) => a.aspect_type));
      });
    };
    eventBus.on('nav:open-detail-sheet', onSheet);
    return () => {
      eventBus.off('nav:open-detail-sheet', onSheet);
    };
  }, []);

  // Also close on Escape
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  /** Only the answer to the newest search is shown. */
  const latest = useRef(0);

  const search = useCallback(async (q: string): Promise<void> => {
    const seq = ++latest.current;
    const trimmed = q.trim();
    if (!trimmed) {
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
              label: 'Total Hours (30 days)',
              value: `${(totalSec / 3600).toFixed(1)} h`,
              sub: `${buckets.reduce((s, b) => s + b.entry_count, 0)} sessions across all buckets`,
              icon: Clock,
            },
            ...buckets.map((b) => {
              const raw = b.bucket.replace('bucket:', '').replace(/_/g, ' ');
              const label = raw.charAt(0).toUpperCase() + raw.slice(1);
              return {
                id: `ti-${b.bucket}`,
                label,
                value: `${(b.total_seconds / 3600).toFixed(1)} h`,
                sub: `${b.entry_count} sessions`,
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
              label: 'Total Hours (30 days)',
              value: `${(totalSec / 3600).toFixed(1)} h`,
              sub: `${projects.length} project${projects.length !== 1 ? 's' : ''} tracked`,
              icon: BarChart2,
            },
            ...projects.slice(0, 8).map((p) => ({
              id: `st-${p.project}`,
              label: p.project || '(No project)',
              value: `${(p.total_seconds / 3600).toFixed(1)} h`,
              sub: `${p.entry_count} sessions · ${(p.billable_ratio * 100).toFixed(0)}% billable`,
              icon: BarChart2,
            } satisfies AnalyticsCard)),
          ];
          if (seq === latest.current) setAnalyticsCards(cards);
        }
      } catch (err) {
        console.error('[analytics] query error:', err);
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
      console.error('[fts] search error:', err);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => void search(query), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [query, search]);

  if (!open) return <></>;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 pt-24">
      <Command
        className="w-full max-w-2xl rounded-xl border border-border bg-popover shadow-2xl"
        shouldFilter={false}
      >
        <Command.Input
          value={query}
          onValueChange={setQuery}
          placeholder="Search notes, tasks, events…"
          className="w-full border-b border-border bg-transparent px-4 py-3 text-sm outline-none placeholder:text-muted-foreground"
          autoFocus
        />
        <Command.List className="max-h-96 overflow-y-auto p-2">
          {/* Phase D — promote-current-entity actions (no query, entity loaded). */}
          {!query.trim() && currentEntityId && (() => {
            const missing = getAllAspectPlugins().filter(
              (p) => !currentEntityTypes.includes(p.type),
            );
            if (missing.length === 0) return null;
            return (
              <Command.Group
                heading={`Add aspect to “${currentEntityTitle}”`}
                className="mb-1 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-[10px] [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wider [&_[cmdk-group-heading]]:text-muted-foreground"
              >
                {missing.map((p) => {
                  const Icon = p.icon;
                  return (
                    <Command.Item
                      key={`promote-${p.type}`}
                      value={`add-${p.type}`}
                      onSelect={() => {
                        eventBus.emit('nav:add-aspect', {
                          entityId: currentEntityId,
                          existingTypes: currentEntityTypes,
                          initialType: p.type as AspectType,
                        });
                        setOpen(false);
                        setQuery('');
                      }}
                      className="flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-sm hover:bg-accent aria-selected:bg-accent"
                    >
                      <Icon className="h-4 w-4 shrink-0 text-muted-foreground" />
                      <span className="flex-1">Add {p.label}</span>
                    </Command.Item>
                  );
                })}
              </Command.Group>
            );
          })()}
          {/* Phase 5 — Analytics overlay for :time and :stats prefixes */}
          {analyticsCards.length > 0 && (
            <Command.Group
              heading="Time Intelligence"
              className="mb-1 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-[10px] [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wider [&_[cmdk-group-heading]]:text-muted-foreground"
            >
              {analyticsCards.map((card) => {
                const CardIcon = card.icon;
                return (
                  <Command.Item
                    key={card.id}
                    value={card.id}
                    onSelect={() => { setOpen(false); setQuery(''); }}
                    className="flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-sm hover:bg-accent aria-selected:bg-accent"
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
          {results.length === 0 && query.trim() && analyticsCards.length === 0 && (
            <Command.Empty className="py-6 text-center text-sm text-muted-foreground">
              No results for "{query}"
            </Command.Empty>
          )}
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
                  className="flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-sm hover:bg-accent aria-selected:bg-accent"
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
                  setOpen(false);
                  setQuery('');
                }}
                className="flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-sm hover:bg-accent aria-selected:bg-accent"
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
                <span className="shrink-0 text-[10px] text-muted-foreground/60 capitalize">
                  {tool?.name ?? r.primaryAspectType}
                </span>
              </Command.Item>
            );
          })}
        </Command.List>
      </Command>
    </div>
  );
}
