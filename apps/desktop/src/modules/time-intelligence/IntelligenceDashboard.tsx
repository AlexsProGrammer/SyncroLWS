/**
 * IntelligenceDashboard — Premium Time Intelligence reporting container.
 *
 * Renders multi-scale statistical metrics computed natively from the local
 * SQLite workspace database. No data leaves the device (DSGVO compliant).
 */
import { formatMoney } from '@/i18n/format';
import { usePrefs } from '@/store/prefsStore';
import { reportError } from '@/core/feedback';
import { ToolToolbar } from '@/ui/components/ToolToolbar';
import { t } from '@/i18n';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  AreaChart,
  Area,
  BarChart,
  Bar,
  Cell,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
  type TooltipContentProps,
} from 'recharts';
import { useWorkspaceStore } from '@/store/workspaceStore';
import { Tabs, TabsContent } from '@/ui/components/tabs';
import { Badge } from '@/ui/components/badge';
import { Button } from '@/ui/components/button';
import type { ToolViewProps } from '@/registry/ToolRegistry';
import {
  getTimeWindowStats,
  getClientMilestones,
  type TimeWindowStats,
  type ClientMilestone,
} from '@/core/time/metrics';
import { Reports } from './components/Reports';
import { LiveRegexTerminal } from './components/LiveRegexTerminal';

// ── Helpers ───────────────────────────────────────────────────────────────────

function secsToHours(s: number): number {
  return Math.round((s / 3600) * 10) / 10;
}

function fmtH(s: number): string {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

function fmtDate(iso: string): string {
  return iso.slice(5); // MM-DD
}

function fmtPct(ratio: number): string {
  return `${Math.round(ratio * 100)}%`;
}

const BUCKET_LABELS: Record<string, string> = {
  get 'bucket:work'() { return t('Work'); },
  get 'bucket:life'() { return t('Life'); },
  get 'bucket:school_uni'() { return t('School / Uni'); },
};

const BUCKET_COLORS: Record<string, string> = {
  'bucket:work': '#3b82f6',
  'bucket:life': '#10b981',
  'bucket:school_uni': '#a855f7',
};

// ── Sub-components ────────────────────────────────────────────────────────────

function MetricCard({
  label,
  value,
  sub,
  accent,
}: {
  label: string;
  value: string;
  sub?: string;
  accent?: string;
}): React.ReactElement {
  return (
    <div className="flex flex-col gap-1 rounded-xl border border-border bg-card p-4">
      <p className="text-xs font-medium uppercase tracking-widest text-muted-foreground">
        {label}
      </p>
      <p className={`text-2xl font-bold tabular-nums ${accent ?? 'text-foreground'}`}>
        {value}
      </p>
      {sub && <p className="text-xs text-muted-foreground">{sub}</p>}
    </div>
  );
}

function HoursTooltip({ active, payload, label }: TooltipContentProps): React.ReactElement | null {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-lg border border-border bg-popover px-3 py-2 text-xs shadow-md">
      <p className="mb-1 font-medium text-foreground">{label}</p>
      {payload.map((p) => (
        <p key={String(p.name)} style={{ color: p.color ?? '#888' }}>
          {p.name}: <strong>{fmtH(Number(p.value) * 3600)}</strong>
        </p>
      ))}
    </div>
  );
}


// ── Notification helper (Web Notifications API — no cloud, DSGVO compliant) ─

async function fireMilestoneNotification(project: string, earnedCents: number): Promise<void> {
  if (!('Notification' in window)) return;
  const title = t('Billing milestone: {{project}}', { project });
  const body = t('Accumulated {{amount}} — time to invoice!', { amount: formatMoney(earnedCents) });
  const doSend = (): void => {
    new Notification(title, {
      body,
      tag: `ti-milestone-${project}`, // OS deduplication key
      silent: false,
    });
  };
  if (Notification.permission === 'granted') {
    doSend();
  } else if (Notification.permission !== 'denied') {
    const perm = await Notification.requestPermission();
    if (perm === 'granted') doSend();
  }
}

// ── Milestone threshold default ($500 = 50 000 cents) ────────────────────────

const DEFAULT_MILESTONE_CENTS = 50_000;
/** Polling interval for the milestone daemon (5 minutes). */
const MILESTONE_POLL_MS = 5 * 60 * 1000;

// ── Main component ────────────────────────────────────────────────────────────

export function IntelligenceDashboardView({ toolInstanceId }: ToolViewProps): React.ReactElement {
  const [stats, setStats] = useState<TimeWindowStats | null>(null);
  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState('overview');
  const [error, setError] = useState<string | null>(null);
  // Milestone daemon state
  const [milestones, setMilestones] = useState<ClientMilestone[]>([]);
  const [milestoneTargetCents, setMilestoneTargetCents] = useState(DEFAULT_MILESTONE_CENTS);
  const firedRef = useRef<Set<string>>(new Set());
  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);

  const loadStats = useCallback(async () => {
    if (!activeWorkspaceId) return;
    setLoading(true);
    setError(null);
    try {
      const result = await getTimeWindowStats();
      setStats(result);
    } catch (err) {
      setError(String(err));
      reportError(t('The statistics could not be loaded'), err);
    } finally {
      setLoading(false);
    }
  }, [activeWorkspaceId]);

  useEffect(() => {
    void loadStats();
  }, [loadStats]);

  // ── Milestone daemon (Step 4.3 / 4.4) ──────────────────────────────────────

  const checkMilestones = useCallback(async () => {
    if (!activeWorkspaceId) return;
    try {
      const data = await getClientMilestones();
      setMilestones(data);
      // Fire a desktop notification for each newly exceeded project
      for (const client of data) {
        if (
          client.earned_cents >= milestoneTargetCents &&
          !firedRef.current.has(client.project)
        ) {
          firedRef.current.add(client.project);
          void fireMilestoneNotification(client.project, client.earned_cents);
        }
      }
    } catch (err) {
      reportError(t('The milestones could not be checked'), err);
    }
  }, [activeWorkspaceId, milestoneTargetCents]);

  useEffect(() => {
    void checkMilestones();
    const id = setInterval(() => void checkMilestones(), MILESTONE_POLL_MS);
    return () => clearInterval(id);
  }, [checkMilestones]);

  // ── Derived values ──────────────────────────────────────────────────────────

  const todayRow = stats?.dailyProfiles[0];
  const weekRow = stats?.weeklyVelocities[0];
  const monthRow = stats?.monthlyBounds[0];
  const topProject = stats?.projectTotals[0];

  const totalTrackedSecs = stats
    ? stats.projectTotals.reduce((s, p) => s + p.total_seconds, 0)
    : 0;
  const totalBillableSecs = stats
    ? stats.projectTotals.reduce((s, p) => s + p.billable_seconds, 0)
    : 0;
  const overallBillableRatio = totalTrackedSecs > 0
    ? totalBillableSecs / totalTrackedSecs
    : 0;

  // Daily trend – chronological order, capped at 30 days
  const dailyChartData = (stats?.dailyProfiles ?? [])
    .slice(0, 30)
    .reverse()
    .map((d) => ({
      day: fmtDate(d.day),
      'Total (h)': secsToHours(d.total_seconds),
      '30d Avg (h)': secsToHours(d.rolling_30d_avg_seconds),
    }));

  // Bucket distribution chart
  const bucketChartData = (stats?.bucketSummary ?? []).map((b) => ({
    name: BUCKET_LABELS[b.bucket] ?? b.bucket,
    Hours: secsToHours(b.total_seconds),
    _bucket: b.bucket,
  }));

  // Weekly velocity – last 12 weeks, chronological
  const weeklyChartData = (stats?.weeklyVelocities ?? [])
    .slice(0, 12)
    .reverse()
    .map((w) => ({
      week: w.week.slice(5),
      'Total (h)': secsToHours(w.total_seconds),
      '4w Avg (h)': secsToHours(w.rolling_4w_avg_seconds),
    }));

  const hasData = stats?.dailyProfiles.some((d) => d.total_seconds > 0) ?? false;

  // ── Render ──────────────────────────────────────────────────────────────────

  return (
    <div className="flex flex-1 min-h-0 flex-col overflow-hidden">
      <ToolToolbar
        instances={{ toolId: 'time-intelligence', instanceId: toolInstanceId }}
        views={{
          value: tab,
          onChange: setTab,
          options: [
            { id: 'overview', label: t('Overview') },
            { id: 'reports', label: t('Reports') },
            { id: 'projects', label: t('Projects') },
            { id: 'patterns', label: t('Patterns') },
            { id: 'milestones', label: t('Milestones') },
            { id: 'regex', label: t('Advanced text rules') },
          ],
        }}
        menu={[{ label: t('Recalculate'), onSelect: () => void loadStats() }]}
      />
      <Tabs value={tab} onValueChange={setTab} className="flex flex-1 min-h-0 flex-col overflow-hidden">
        {stats && (
          <p className="px-4 pt-2 text-right text-xs text-muted-foreground">{t('Calculated in {{ms}} ms', { ms: stats.computedMs.toFixed(0) })}</p>
        )}

        <TabsContent value="reports" className="data-[state=active]:flex flex-1 min-h-0 flex-col overflow-auto p-4">
          <Reports />
        </TabsContent>

        {/* ── Overview ─────────────────────────────────────────────── */}
        <TabsContent
          value="overview"
          className="data-[state=active]:flex flex-1 min-h-0 flex-col overflow-auto p-4 gap-5"
        >
          {error && (
            <p className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
              {error}
            </p>
          )}

          {loading && !stats && (
            <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground animate-pulse">
              {t('Computing metrics…')}
            </div>
          )}

          {!activeWorkspaceId && (
            <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
              {t('Open a workspace to see time intelligence.')}
            </div>
          )}

          {stats && (
            <>
              {/* Metric cards */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <MetricCard
                  label={t('Today')}
                  value={fmtH(todayRow?.total_seconds ?? 0)}
                  sub={`${fmtH(todayRow?.billable_seconds ?? 0)} billable`}
                />
                <MetricCard
                  label={t('This week')}
                  value={fmtH(weekRow?.total_seconds ?? 0)}
                  sub={`4w avg ${fmtH(weekRow?.rolling_4w_avg_seconds ?? 0)}`}
                />
                <MetricCard
                  label={t('This month')}
                  value={fmtH(monthRow?.total_seconds ?? 0)}
                  sub={`${monthRow?.entry_count ?? 0} entries`}
                />
                <MetricCard
                  label={t('Billable ratio')}
                  value={fmtPct(overallBillableRatio)}
                  sub={topProject ? `Top: ${topProject.project}` : undefined}
                  accent="text-green-700 dark:text-green-400"
                />
              </div>

              {/* Daily trend */}
              {hasData && (
                <section>
                  <p className="mb-2 text-xs font-medium uppercase tracking-widest text-muted-foreground">
                    {t('Daily Trend — last 30 days')}
                  </p>
                  <div className="rounded-xl border border-border bg-card p-3">
                    <ResponsiveContainer width="100%" height={180}>
                      <AreaChart data={dailyChartData} margin={{ top: 4, right: 4, left: -16, bottom: 0 }}>
                        <defs>
                          <linearGradient id="tiGradTotal" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor="#6366f1" stopOpacity={0.3} />
                            <stop offset="95%" stopColor="#6366f1" stopOpacity={0} />
                          </linearGradient>
                        </defs>
                        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                        <XAxis
                          dataKey="day"
                          tick={{ fontSize: 12 }}
                          tickLine={false}
                          axisLine={false}
                          interval="preserveStartEnd"
                        />
                        <YAxis
                          tick={{ fontSize: 12 }}
                          tickLine={false}
                          axisLine={false}
                          unit="h"
                          width={32}
                        />
                        <Tooltip content={HoursTooltip} />
                        <Area
                          type="monotone"
                          dataKey="Total (h)"
                          stroke="#6366f1"
                          fill="url(#tiGradTotal)"
                          strokeWidth={2}
                          dot={false}
                        />
                        <Area
                          type="monotone"
                          dataKey="30d Avg (h)"
                          stroke="#f97316"
                          fill="none"
                          strokeWidth={1.5}
                          strokeDasharray="4 2"
                          dot={false}
                        />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                </section>
              )}

              {/* Bucket distribution */}
              {bucketChartData.length > 0 && (
                <section>
                  <p className="mb-2 text-xs font-medium uppercase tracking-widest text-muted-foreground">
                    {t('Life Bucket Distribution')}
                  </p>
                  <div className="rounded-xl border border-border bg-card p-3">
                    <ResponsiveContainer width="100%" height={140}>
                      <BarChart data={bucketChartData} margin={{ top: 4, right: 4, left: -16, bottom: 0 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
                        <XAxis dataKey="name" tick={{ fontSize: 12 }} tickLine={false} axisLine={false} />
                        <YAxis tick={{ fontSize: 12 }} tickLine={false} axisLine={false} unit="h" width={32} />
                        <Tooltip content={HoursTooltip} />
                        <Bar dataKey="Hours" radius={[4, 4, 0, 0]}>
                          {bucketChartData.map((entry, i) => (
                            <Cell key={i} fill={BUCKET_COLORS[entry._bucket] ?? '#6366f1'} />
                          ))}
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </section>
              )}

              {!hasData && (
                <div className="flex flex-1 items-center justify-center py-16 text-center text-sm text-muted-foreground">
                  {t('No time log data yet.')}
                  <br />
                  {t('Start tracking in the Time Tracker module.')}
                </div>
              )}
            </>
          )}
        </TabsContent>

        {/* ── Projects ─────────────────────────────────────────────── */}
        <TabsContent
          value="projects"
          className="data-[state=active]:flex flex-1 min-h-0 flex-col overflow-auto p-4 gap-4"
        >
          {stats && stats.projectTotals.length > 0 ? (
            <div>
              <p className="mb-2 text-xs font-medium uppercase tracking-widest text-muted-foreground">
                {t('Project Breakdown — last 90 days')}
              </p>
              <div className="flex flex-col gap-2">
                {stats.projectTotals.map((p) => (
                  <div
                    key={p.project}
                    className="flex items-center gap-3 rounded-lg border border-border bg-card px-4 py-2.5"
                  >
                    <div className="flex-1 min-w-0">
                      <p className="truncate text-sm font-medium text-foreground">{p.project}</p>
                      <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                        <div
                          className="h-full rounded-full bg-primary/70"
                          style={{
                            width: `${Math.min(
                              100,
                              (p.total_seconds / (stats.projectTotals[0]?.total_seconds ?? 1)) * 100,
                            )}%`,
                          }}
                        />
                      </div>
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="text-sm font-semibold tabular-nums text-foreground">
                        {fmtH(p.total_seconds)}
                      </p>
                      <div className="flex items-center justify-end gap-1.5">
                        {p.billable_seconds > 0 && (
                          <Badge
                            variant="outline"
                            className="h-4 border-green-500/30 px-1 text-xs text-green-700 dark:text-green-400"
                          >
                            {fmtPct(p.billable_ratio)}
                          </Badge>
                        )}
                        {p.earned_cents > 0 && (
                          <span className="text-xs text-green-700 dark:text-green-400">
                            {formatMoney(p.earned_cents)}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className="flex flex-1 items-center justify-center py-16 text-center text-sm text-muted-foreground">
              {loading
                ? t('Computing…')
                : t('No project data. Tag time entries with [ProjectName] to track projects.')}
            </div>
          )}
        </TabsContent>

        {/* ── Patterns ─────────────────────────────────────────────── */}
        <TabsContent
          value="patterns"
          className="data-[state=active]:flex flex-1 min-h-0 flex-col overflow-auto p-4 gap-5"
        >
          {loading && !stats && (
            <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground animate-pulse">
              {t('Computing…')}
            </div>
          )}

          {stats && (
            <>
              {hasData && (
                <section>
                  <p className="mb-2 text-xs font-medium uppercase tracking-widest text-muted-foreground">
                    {t('Weekly Velocity — last 12 weeks')}
                  </p>
                  <div className="rounded-xl border border-border bg-card p-3">
                    <ResponsiveContainer width="100%" height={180}>
                      <BarChart data={weeklyChartData} margin={{ top: 4, right: 4, left: -16, bottom: 0 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
                        <XAxis dataKey="week" tick={{ fontSize: 12 }} tickLine={false} axisLine={false} />
                        <YAxis tick={{ fontSize: 12 }} tickLine={false} axisLine={false} unit="h" width={32} />
                        <Tooltip content={HoursTooltip} />
                        <Legend wrapperStyle={{ fontSize: 12 }} />
                        <Bar dataKey="Total (h)" fill="#6366f1" radius={[3, 3, 0, 0]} />
                        <Bar dataKey="4w Avg (h)" fill="#f97316" radius={[3, 3, 0, 0]} opacity={0.7} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </section>
              )}

              {stats.tagConcentration.length > 0 && (
                <section>
                  <p className="mb-2 text-xs font-medium uppercase tracking-widest text-muted-foreground">
                    {t('Tag Concentration')}
                  </p>
                  <div className="flex flex-col gap-1.5">
                    {stats.tagConcentration.slice(0, 15).map((t) => (
                      <div
                        key={t.tag}
                        className="flex items-center gap-3 rounded-lg border border-border bg-card px-3 py-2"
                      >
                        <Badge variant="outline" className="shrink-0 px-1.5 font-mono text-xs">
                          #{t.tag}
                        </Badge>
                        <div className="flex-1 h-1.5 overflow-hidden rounded-full bg-muted">
                          <div
                            className="h-full rounded-full bg-primary/60"
                            style={{
                              width: `${Math.min(
                                100,
                                (t.total_seconds / (stats.tagConcentration[0]?.total_seconds ?? 1)) * 100,
                              )}%`,
                            }}
                          />
                        </div>
                        <span className="shrink-0 text-xs tabular-nums text-foreground">
                          {fmtH(t.total_seconds)}
                        </span>
                        <span className="shrink-0 text-xs text-muted-foreground">{t.count}×</span>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {!hasData && stats.tagConcentration.length === 0 && (
                <div className="flex flex-1 items-center justify-center py-16 text-center text-sm text-muted-foreground">
                  {t('No pattern data yet.')}
                </div>
              )}
            </>
          )}
        </TabsContent>

        {/* ── Milestones ───────────────────────────────────────────── */}
        <TabsContent
          value="milestones"
          className="data-[state=active]:flex flex-1 min-h-0 flex-col overflow-auto p-4 gap-4"
        >
          {/* Threshold configurator */}
          <div className="flex items-center gap-3 rounded-xl border border-border bg-card px-4 py-3">
            <div className="flex-1">
              <p className="text-xs font-medium text-foreground">{t('Alert threshold per client')}</p>
              <p className="text-xs text-muted-foreground">{t('Fire a desktop notification when accumulated billable earnings exceed this amount.')}</p>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <span className="text-sm font-medium text-muted-foreground">{usePrefs.getState().currency}</span>
              <input
                type="number"
                min={1}
                step={50}
                value={milestoneTargetCents / 100}
                onChange={(e) => {
                  const v = Math.max(1, parseFloat(e.target.value) || 1);
                  firedRef.current.clear(); // reset fired set on threshold change
                  setMilestoneTargetCents(Math.round(v * 100));
                }}
                className="w-24 rounded-lg border border-border bg-background px-2 py-1.5 text-right text-sm tabular-nums text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
              />
            </div>
          </div>

          {/* Client milestone list */}
          {milestones.length > 0 ? (
            <div className="flex flex-col gap-2">
              <p className="text-xs font-medium uppercase tracking-widest text-muted-foreground">
                {t('Billable Earnings — last 365 days')}
              </p>
              {milestones.map((m) => {
                const pct = Math.min(100, (m.earned_cents / milestoneTargetCents) * 100);
                const exceeded = m.earned_cents >= milestoneTargetCents;
                return (
                  <div
                    key={m.project}
                    className={`flex items-center gap-3 rounded-lg border bg-card px-4 py-2.5 ${
                      exceeded ? 'border-green-500/40' : 'border-border'
                    }`}
                  >
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <p className="truncate text-sm font-medium text-foreground">{m.project}</p>
                        {exceeded && (
                          <span className="shrink-0 rounded-full bg-green-500/15 px-1.5 py-0.5 text-xs font-medium text-green-700 dark:text-green-400">
                            {t('MILESTONE')}
                          </span>
                        )}
                      </div>
                      <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                        <div
                          className={`h-full rounded-full transition-all ${
                            exceeded ? 'bg-green-500' : 'bg-primary/60'
                          }`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="text-sm font-semibold tabular-nums text-foreground">
                        {formatMoney(m.earned_cents)}
                      </p>
                      <p className="text-xs text-muted-foreground">{t('{{count}} entries', { count: m.entry_count })}</p>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="flex flex-1 items-center justify-center py-16 text-center text-sm text-muted-foreground">
              {t('No billable data yet.')}<br />
              {t('Mark time entries as billable and set an hourly rate to track milestones.')}
            </div>
          )}
        </TabsContent>

        {/* ── Regex Lab ────────────────────────────────────────────── */}
        <TabsContent
          value="regex"
          className="data-[state=active]:flex flex-1 min-h-0 flex-col overflow-auto p-4"
        >
          <LiveRegexTerminal toolInstanceId={toolInstanceId} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
