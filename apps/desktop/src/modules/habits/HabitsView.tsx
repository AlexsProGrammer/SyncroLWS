/**
 * HabitsView — Hybrid-entity edition.
 * core.title=name, core.icon, core.color; habit aspect holds frequency/target/completions/archived.
 */
import { formatDate } from '@/i18n/format';
import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { eventBus } from '@/core/events';
import { useEntityEvents } from '@/ui/hooks/useEntityEvents';
import {
  createEntity,
  listByAspect,
  updateAspect,
  type AspectWithCore,
} from '@/core/entityStore';
import { Button } from '@/ui/components/button';
import { Input } from '@/ui/components/input';
import { Badge } from '@/ui/components/badge';
import { Archive, Flame, Pencil, Trash2 } from 'lucide-react';
import { ToolToolbar } from '@/ui/components/ToolToolbar';
import { EmptyState } from '@/ui/components/EmptyState';
import { IconButton } from '@/ui/components/IconButton';
import { deleteWithUndo } from '@/core/trash';
import { run, reportError } from '@/core/feedback';
import { applyFilters, useFilters, isFiltered } from '@/core/filters';
import { useCurrentList } from '@/store/detailStore';
import { t } from '@/i18n';
import { EntityRowContextMenu } from '@/ui/components/EntityRowContextMenu';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/ui/components/dialog';
import type { HabitAspectData } from '@syncrohws/shared-types';
import { addDays, parseDateKey } from '@/lib/date';
import { isOff, periodKey, streakOf, type Frequency } from '@/core/habitPeriod';
import { ScheduleFields } from './ScheduleFields';

// ── Helpers ───────────────────────────────────────────────────────────────────

function dataOf(item: AspectWithCore): Partial<HabitAspectData> {
  return item.aspect.data as Partial<HabitAspectData>;
}

export function getStreak(
  completions: Record<string, number>,
  targetCount: number,
  frequency: Frequency,
  off: Partial<HabitAspectData> = {},
): number {
  return streakOf({ ...off, completions, target_count: targetCount, frequency });
}

/** The last 90 days of a daily habit, or the last 13 weeks of a weekly one. */
export function graphCells(frequency: Frequency): { key: string; label: string }[] {
  const [count, step] = frequency === 'daily' ? [90, 1] : [13, 7];
  return Array.from({ length: count }, (_, i) => {
    const key = periodKey(frequency, addDays(new Date(), -(count - 1 - i) * step));
    const day = formatDate(parseDateKey(key), { month: 'short', day: 'numeric' });
    return { key, label: frequency === 'daily' ? day : t('Week of {{day}}', { day }) };
  });
}

const frequencyName = (f: Frequency): string => (f === 'daily' ? t('daily') : t('weekly'));
const streakText = (count: number, f: Frequency): string =>
  f === 'daily' ? t('{{count}} day streak', { count }) : t('{{count}} week streak', { count });

// ── ContributionGraph ─────────────────────────────────────────────────────────

function ContributionGraph({
  completions, target, color, frequency,
}: {
  completions: Record<string, number>;
  target: number;
  color: string;
  frequency: Frequency;
}): React.ReactElement {
  const days = graphCells(frequency);
  return (
    <div className="flex flex-wrap gap-[3px]">
      {days.map((d) => {
        const count = completions[d.key] ?? 0;
        const ratio = Math.min(count / target, 1);
        return (
          <div
            key={d.key}
            className="h-3 w-3 rounded-sm"
            title={`${d.label}: ${count}/${target}`}
            style={{
              backgroundColor: ratio === 0 ? 'hsl(var(--muted))' : color,
              opacity: ratio === 0 ? 1 : 0.25 + ratio * 0.75,
            }}
          />
        );
      })}
    </div>
  );
}

// ── Main component ────────────────────────────────────────────────────────────

export function HabitsView({ toolInstanceId }: { toolInstanceId?: string }): React.ReactElement {
  const [habits, setHabits] = useState<AspectWithCore[]>([]);
  const [showArchived, setShowArchived] = useState(false);
  const [filters, setFilters] = useFilters(toolInstanceId ?? 'habits');
  const [showCreateDialog, setShowCreateDialog] = useState(false);
  const [selectedHabit, setSelectedHabit] = useState<AspectWithCore | null>(null);

  // New habit form
  const [newName, setNewName] = useState('');
  const [newIcon, setNewIcon] = useState('✅');
  const [newColor, setNewColor] = useState('#22c55e');
  const [newFrequency, setNewFrequency] = useState<'daily' | 'weekly'>('daily');
  const [newTarget, setNewTarget] = useState(1);

  // ── Load ──────────────────────────────────────────────────────────────────

  const load = useCallback(async () => {
    try {
      const items = await listByAspect('habit', { tool_instance_id: toolInstanceId ?? null });
      // Stable sort by created_at ascending
      items.sort((a, b) => a.core.created_at.localeCompare(b.core.created_at));
      setHabits(items);
    } catch (err) {
      reportError(t("The habits couldn't be loaded. Please try again."), err);
    }
  }, [toolInstanceId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEntityEvents(load, { aspectType: 'habit' });

  // Keep selectedHabit in sync with reloaded list
  useEffect(() => {
    if (!selectedHabit) return;
    const fresh = habits.find((h) => h.core.id === selectedHabit.core.id);
    if (fresh && fresh !== selectedHabit) setSelectedHabit(fresh);
  }, [habits, selectedHabit]);

  // Open detail sheet handlers
  const openDetail = useCallback((id: string) => {
    eventBus.emit('nav:open-detail-sheet', { id, initialAspectType: 'habit' });
  }, []);

  useEffect(() => {
    const onNav = ({ id, type }: { id: string; type: string }): void => {
      if (type === 'habit') openDetail(id);
    };
    eventBus.on('nav:open-entity', onNav);
    return () => { eventBus.off('nav:open-entity', onNav); };
  }, [openDetail]);

  // ── Create habit ──────────────────────────────────────────────────────────

  const createHabit = useCallback(async () => {
    if (!newName.trim()) return;
    try {
      await createEntity({
        core: {
          title: newName.trim(),
          icon: newIcon,
          color: newColor,
        },
        aspects: [
          {
            aspect_type: 'habit',
            data: {
              frequency: newFrequency,
              target_count: newTarget,
              completions: {},
              archived: false,
            },
            tool_instance_id: toolInstanceId ?? null,
          },
        ],
      });
      setNewName('');
      setNewIcon('✅');
      setNewColor('#22c55e');
      setNewFrequency('daily');
      setNewTarget(1);
      setShowCreateDialog(false);
    } catch (err) {
      reportError(t("The habit couldn't be saved. Please try again."), err);
    }
  }, [newName, newIcon, newColor, newFrequency, newTarget, toolInstanceId]);

  // ── Toggle completion ─────────────────────────────────────────────────────

  const toggleCompletion = useCallback(async (item: AspectWithCore) => {
    const data = dataOf(item);
    const frequency = data.frequency ?? 'daily';
    const target = data.target_count ?? 1;
    const key = periodKey(frequency);
    const completions = { ...(data.completions ?? {}) };
    const current = completions[key] ?? 0;
    const next = current >= target ? 0 : current + 1;
    if (next === 0) delete completions[key];
    else completions[key] = next;
    await run(() => updateAspect(item.aspect.id, { data: { completions } }), {
      error: t("The habit couldn't be saved. Please try again."),
      retry: true,
    });
  }, []);

  // ── Archive / delete ──────────────────────────────────────────────────────

  const archiveHabit = useCallback(async (item: AspectWithCore) => {
    await run(() => updateAspect(item.aspect.id, { data: { archived: true } }), {
      error: t("The habit couldn't be saved. Please try again."),
    });
  }, []);

  const deleteHabit = useCallback(async (item: AspectWithCore) => {
    setSelectedHabit(null);
    await deleteWithUndo(item.core.id, 'habit');
  }, []);

  // ── Filtered habits ───────────────────────────────────────────────────────

  const { activeHabits, archivedHabits } = useMemo(() => {
    const active: AspectWithCore[] = [];
    const archived: AspectWithCore[] = [];
    for (const h of applyFilters(habits, filters, (item) => ({
      text: item.core.title,
      tags: item.core.tags,
      project: item.core.parent_id,
    }))) {
      if (dataOf(h).archived) archived.push(h);
      else active.push(h);
    }
    return { activeHabits: active, archivedHabits: archived };
  }, [habits, filters]);
  useCurrentList(activeHabits.map((h) => h.core.id));

  /**
   * Derived per-habit stats — streak computation walks up to ~1000 dates,
   * so memoize so unrelated re-renders (dialog toggles, etc.) don't repay
   * the cost.
   */
  const activeHabitsDerived = useMemo(() => {
    return activeHabits.map((item) => {
      const data = dataOf(item);
      const frequency = data.frequency ?? 'daily';
      const target = data.target_count ?? 1;
      const completions = data.completions ?? {};
      const key = periodKey(frequency);
      const current = completions[key] ?? 0;
      const completed = current >= target;
      const streak = getStreak(completions, target, frequency, data);
      const off = !completed && isOff(data);
      return { item, data, frequency, target, completions, key, current, completed, streak, off };
    });
  }, [activeHabits]);

  const dueCount = activeHabitsDerived.filter((h) => !h.off).length;
  const completedCount = useMemo(
    () => activeHabitsDerived.filter((h) => h.completed).length,
    [activeHabitsDerived],
  );

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <ToolToolbar
        instances={{ toolId: 'habits', instanceId: toolInstanceId }}
        filters={{ value: filters, onChange: setFilters, text: true, tags: habits.flatMap((h) => h.core.tags), project: true }}
        menu={archivedHabits.length > 0 ? [{
          label: showArchived ? t('Hide archived') : t('Show archived ({{count}})', { count: archivedHabits.length }),
          onSelect: () => setShowArchived(!showArchived),
        }] : []}
        primaryAction={{ label: t('Habit'), onClick: () => setShowCreateDialog(true) }}
      />

      <div className="flex flex-1 flex-col gap-2 overflow-auto p-4">
        {activeHabits.length > 0 && (
          <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
            {t('Today’s habits')}
            <Badge variant="outline" className="text-xs">{completedCount}/{dueCount}</Badge>
          </h3>
        )}
        {activeHabits.length === 0 &&
          (isFiltered(filters) && habits.length > 0 ? (
            <EmptyState text={t('No results for these filters.')} />
          ) : (
            <EmptyState text={t('Habits are things you tick off every day or week. Streaks show how you are doing.')} action={t('Create a habit')} onAction={() => setShowCreateDialog(true)} />
          ))}
        {activeHabitsDerived.map(({ item, frequency, target, current, completed, streak, off }) => {
          const color = item.core.color;
          const icon = item.core.icon || '✅';

          return (
            <EntityRowContextMenu
              key={item.core.id}
              entityId={item.core.id}
              existingTypes={['habit']}
              openInitialAspectType="habit"
              onDelete={() => void deleteHabit(item)}
            >
            <div
              className="group flex items-center gap-3 rounded-lg border border-border bg-card p-3 transition-colors hover:border-primary/30"
            >
              <button
                type="button"
                aria-pressed={completed}
                aria-label={t('{{name}}: {{current}} of {{target}} done', { name: item.core.title, current, target })}
                onClick={() => void toggleCompletion(item)}
                className="flex h-10 w-10 items-center justify-center rounded-full text-xl transition-transform hover:scale-110"
                style={{
                  backgroundColor: completed ? color + '20' : 'transparent',
                  border: `2px solid ${completed ? color : 'hsl(var(--border))'}`,
                }}
              >
                {completed ? icon : <span className="text-sm text-muted-foreground">{current}</span>}
              </button>

              <div
                className="flex-1 cursor-pointer"
                role="button"
                tabIndex={0}
                onKeyDown={(e) => e.key === 'Enter' && setSelectedHabit(item)}
                onClick={() => setSelectedHabit(item)}
              >
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium text-foreground">{item.core.title}</span>
                  <Badge variant="outline" className="text-xs">{frequencyName(frequency)}</Badge>
                  {off && <Badge variant="secondary" className="text-xs">{t('Off')}</Badge>}
                  {target > 1 && (
                    <span className="text-xs text-muted-foreground">{current}/{target}</span>
                  )}
                </div>
                {streak > 0 && (
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    <Flame className="mr-1 inline h-3 w-3" aria-hidden />
                    {streakText(streak, frequency)}
                  </p>
                )}
              </div>

              <div className="w-20">
                <div className="h-1.5 rounded-full bg-muted">
                  <div
                    className="h-1.5 rounded-full transition-all"
                    style={{
                      width: `${Math.min((current / target) * 100, 100)}%`,
                      backgroundColor: color,
                    }}
                  />
                </div>
              </div>

              <IconButton label={t('Open details')} onClick={() => openDetail(item.core.id)}>
                <Pencil className="h-3.5 w-3.5" aria-hidden />
              </IconButton>
              <IconButton label={t('Archive')} onClick={() => void archiveHabit(item)}>
                <Archive className="h-3.5 w-3.5" aria-hidden />
              </IconButton>
            </div>
            </EntityRowContextMenu>
          );
        })}

        {showArchived && archivedHabits.map((item) => (
          <div
            key={item.core.id}
            className="flex items-center gap-3 rounded-lg border border-border bg-card p-3 opacity-50"
          >
            <span className="text-xl">{item.core.icon || '✅'}</span>
            <span className="flex-1 text-sm text-muted-foreground line-through">{item.core.title}</span>
            <IconButton label={t('Delete')} className="hover:text-destructive" onClick={() => void deleteHabit(item)}>
              <Trash2 className="h-3.5 w-3.5" aria-hidden />
            </IconButton>
          </div>
        ))}
      </div>

      {/* ── Create dialog ──────────────────────────────────── */}
      <Dialog open={showCreateDialog} onOpenChange={setShowCreateDialog}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{t('New habit')}</DialogTitle>
          </DialogHeader>

          <div className="mt-2 space-y-3">
            <div>
              <label className="mb-1 block text-xs text-muted-foreground">{t('Name')}</label>
              <Input
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder={t('e.g. Drink water')}
                aria-label={t('Name')}
                autoFocus
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs text-muted-foreground">{t('Icon')}</label>
                <Input
                  value={newIcon}
                  onChange={(e) => setNewIcon(e.target.value)}
                  className="text-center text-lg"
                  maxLength={2}
                  aria-label={t('Icon')}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-muted-foreground">{t('Color')}</label>
                <div className="flex items-center gap-2">
                  <input
                    type="color"
                    aria-label={t('Color')}
                    value={newColor}
                    onChange={(e) => setNewColor(e.target.value)}
                    className="h-8 w-8 cursor-pointer rounded border border-border"
                  />
                  <Input
                    value={newColor}
                    onChange={(e) => setNewColor(e.target.value)}
                    aria-label={t('Color code')}
                    className="h-8 flex-1 text-xs"
                  />
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs text-muted-foreground">{t('Frequency')}</label>
                <div className="flex gap-1">
                  {(['daily', 'weekly'] as const).map((f) => (
                    <button
                      key={f}
                      type="button"
                      aria-pressed={newFrequency === f}
                      onClick={() => setNewFrequency(f)}
                      className={`flex-1 rounded px-2 py-1.5 text-xs font-medium transition-colors ${
                        newFrequency === f
                          ? 'bg-primary text-primary-foreground'
                          : 'bg-muted text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      {frequencyName(f)}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs text-muted-foreground">{newFrequency === 'daily' ? t('Times per day') : t('Times per week')}</label>
                <Input
                  type="number"
                  min={1}
                  max={100}
                  value={newTarget}
                  onChange={(e) => setNewTarget(Math.max(1, Number(e.target.value) || 1))}
                  aria-label={newFrequency === 'daily' ? t('Times per day') : t('Times per week')}
                  className="h-8 text-sm"
                />
              </div>
            </div>

            <Button onClick={() => void createHabit()} className="w-full" disabled={!newName.trim()}>
              {t('Create habit')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── Detail dialog with contribution graph ──────────── */}
      <Dialog open={!!selectedHabit} onOpenChange={(open) => !open && setSelectedHabit(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <span>{selectedHabit?.core.icon || '✅'}</span>
              <span>{selectedHabit?.core.title}</span>
            </DialogTitle>
          </DialogHeader>

          {selectedHabit && (() => {
            const d = dataOf(selectedHabit);
            const frequency = d.frequency ?? 'daily';
            const target = d.target_count ?? 1;
            const completions = d.completions ?? {};
            const color = selectedHabit.core.color;
            return (
              <div className="mt-2 space-y-4">
                <div className="flex flex-wrap items-center gap-3">
                  <Badge variant="outline">{frequencyName(frequency)}</Badge>
                  <Badge variant="secondary">
                    {streakText(getStreak(completions, target, frequency, d), frequency)}
                  </Badge>
                  <Badge variant="secondary">
                    {frequency === 'daily' ? t('Target: {{count}} per day', { count: target }) : t('Target: {{count}} per week', { count: target })}
                  </Badge>
                </div>

                <div>
                  <label className="mb-2 block text-xs font-medium text-muted-foreground">
                    {frequency === 'daily' ? t('Last 90 days') : t('Last 13 weeks')}
                  </label>
                  <ContributionGraph completions={completions} target={target} color={color} frequency={frequency} />
                </div>

                <ScheduleFields
                  data={d}
                  onChange={(patch) =>
                    void run(() => updateAspect(selectedHabit.aspect.id, { data: patch }), {
                      error: t("The habit couldn't be saved. Please try again."),
                    })
                  }
                />

                <div className="flex justify-end gap-2">
                  <Button variant="outline" size="sm" onClick={() => openDetail(selectedHabit.core.id)}>
                    {t('Open details')}
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => void archiveHabit(selectedHabit)}>
                    {t('Archive')}
                  </Button>
                  <Button variant="destructive" size="sm" onClick={() => void deleteHabit(selectedHabit)}>
                    {t('Delete')}
                  </Button>
                </div>
              </div>
            );
          })()}
        </DialogContent>
      </Dialog>
    </div>
  );
}
