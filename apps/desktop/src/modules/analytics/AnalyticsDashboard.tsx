import { formatNumber } from '@/i18n/format';
import { reportError } from '@/core/feedback';
import { localDateKey } from '@/lib/date';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  ComposedChart,
  Bar,
  Line,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
} from 'recharts';
import { getWorkspaceDB } from '@/core/db';
import { cn } from '@/lib/utils';
import { useWorkspaceStore } from '@/store/workspaceStore';
import { CSVImportZone } from './components/CSVImportZone';
import { ToolToolbar } from '@/ui/components/ToolToolbar';
import { t } from '@/i18n';
import { AxisConfigurator, DEFAULT_AXIS_CONFIG } from './components/AxisConfigurator';
import type { AxisConfig, YSeriesItem } from './components/AxisConfigurator';
import { buildAggregationQuery, mapToChartPoints, applyLocalPreprocessing } from './utils/aggregationEngine';
import type { AggRow, RawRow, ChartPoint } from './utils/aggregationEngine';
import type { ToolViewProps } from '@/registry/ToolRegistry';
import { getMetrics, type MetricSource } from '@/registry/capabilities';
import { useEntityEvents } from '@/ui/hooks/useEntityEvents';
import { run } from '@/core/feedback';
import { confirmAction, promptText } from '@/ui/components/ConfirmDialog';
import { IconButton } from '@/ui/components/IconButton';
import { Pencil, RefreshCw, Trash2 } from 'lucide-react';
import {
  deleteDataset,
  listDashboards,
  migrateLegacyDashboards,
  remapColumns,
  renameDataset,
  replaceRows,
  saveDashboard,
  type Dashboard,
} from './dashboards';
import { importDataset, pickDataFile } from './importFile';

// ── Types ─────────────────────────────────────────────────────────────────────

interface DatasetRow {
  id: string;
  name: string;
  row_count: number;
  headers: string; // JSON-encoded string[]
  created_at: string;
}

function parseHeaders(raw: string): string[] {
  try {
    return JSON.parse(raw) as string[];
  } catch {
    return [];
  }
}

/**
 * Ensures configs persisted before the categorical-encoder feature was added
 * always carry the required `mode` and `mappingRules` fields on every series
 * item. Reads through `Partial` so TypeScript does not complain about
 * properties that are guaranteed by the type but may be absent in old JSON.
 */
function normalizeAxisConfig(config: AxisConfig): AxisConfig {
  return {
    ...config,
    ySeries: config.ySeries.map((s): YSeriesItem => {
      const raw: Partial<YSeriesItem> = s;
      return {
        ...s,
        mode: raw.mode ?? 'numeric',
        mappingRules: raw.mappingRules ?? {},
      };
    }),
  };
}

/** `null` if the dataset is not on this device. */
async function nameOf(datasetId: string): Promise<string | null> {
  const rows = await getWorkspaceDB().select<{ name: string }[]>(
    `SELECT name FROM analytics_datasets WHERE id = ? LIMIT 1`,
    [datasetId],
  );
  return rows[0]?.name ?? null;
}

// ── App data ──────────────────────────────────────────────────────────────────

export function MetricChart({ metric }: { metric: MetricSource }): React.ReactElement {
  const [points, setPoints] = useState<{ x: string; y: number }[] | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => {
    metric.list().then(setPoints, (err: unknown) => {
      reportError(t('A number could not be calculated'), err);
      setFailed(true);
    });
  }, [metric]);
  useEffect(load, [load]);
  useEntityEvents(load);

  return (
    <div className="flex flex-1 flex-col gap-3 overflow-hidden p-6">
      <h2 className="text-sm font-semibold text-foreground">{metric.label}</h2>
      {failed ? (
        <p className="text-sm text-destructive">{t('The data could not be read.')}</p>
      ) : points?.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('No data yet.')}</p>
      ) : (
        <div className="min-h-0 flex-1">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={points ?? []}>
              <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
              <XAxis dataKey="x" tick={{ fontSize: 12 }} />
              <YAxis tick={{ fontSize: 12 }} />
              <Tooltip />
              <Bar dataKey="y" name={metric.unit} fill="hsl(var(--primary))" />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}

// ── Component ─────────────────────────────────────────────────────────────────

export function AnalyticsDashboardView({ toolInstanceId }: ToolViewProps): React.ReactElement {
  const [datasets, setDatasets] = useState<DatasetRow[]>([]);
  const [dashboards, setDashboards] = useState<Dashboard[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [axisConfig, setAxisConfig] = useState<AxisConfig>(DEFAULT_AXIS_CONFIG);
  const [chartPoints, setChartPoints] = useState<ChartPoint[]>([]);
  const [queryError, setQueryError] = useState<string | null>(null);
  const [cutOff, setCutOff] = useState<string | null>(null);
  const [isQuerying, setIsQuerying] = useState(false);

  // null = currently loading (block saves); string = JSON of last persisted config
  const lastSavedConfigRef = useRef<string | null>(null);
  const importRef = useRef<(() => void) | null>(null);
  /** A change that waits for its save; run at once when the dataset is left. */
  const pendingSave = useRef<(() => void) | null>(null);

  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const [metricId, setMetricId] = useState<string | null>(null);
  const metrics = React.useMemo(() => getMetrics(), []);
  const metric = metrics.find((m) => m.id === metricId);

  const loadDatasets = useCallback(async () => {
    try {
      const db = getWorkspaceDB();
      const rows = await db.select<DatasetRow[]>(
        `SELECT id, name, row_count, headers, created_at
           FROM analytics_datasets
          ORDER BY created_at DESC`,
        [],
      );
      await migrateLegacyDashboards(rows);
      setDatasets(rows);
      setDashboards(await listDashboards(toolInstanceId));
      setLoadError(null);
    } catch (err) {
      reportError(t('The data sets could not be loaded'), err);
      setLoadError(t('Could not load datasets from workspace database.'));
    }
  }, [toolInstanceId]);
  useEntityEvents(loadDatasets);

  // Reload whenever the active workspace changes
  useEffect(() => {
    void loadDatasets();
  }, [loadDatasets, activeWorkspaceId]);

  // Re-run the aggregation query when the selected dataset or axis config changes
  const runQuery = useCallback(async () => {
    if (!selectedId) {
      setChartPoints([]);
      return;
    }
    const built = buildAggregationQuery(selectedId, axisConfig);
    if (!built) {
      setChartPoints([]);
      return;
    }
    setIsQuerying(true);
    setQueryError(null);
    try {
      const db = getWorkspaceDB();

      // Say so when the chart does not show everything.
      const [total] = await db.select<{ n: number }[]>(built.countSql, [...built.params]);
      setCutOff(
        (total?.n ?? 0) > built.limit
          ? t(built.mode === 'raw' ? 'First {{shown}} of {{total}} rows' : 'First {{shown}} of {{total}} groups', { shown: formatNumber(built.limit), total: formatNumber(total!.n) })
          : null,
      );

      if (built.mode === 'raw') {
        // Preprocessing path: fetch raw text cells and run the JS pipeline.
        const rawRows = await db.select<RawRow[]>(built.sql, [...built.params]);
        const ds = datasets.find((d) => d.id === selectedId);
        const headers = ds ? parseHeaders(ds.headers) : [];
        try {
          setChartPoints(applyLocalPreprocessing(rawRows, axisConfig, headers));
        } catch (preprocessErr) {
          reportError(t('The data could not be prepared'), preprocessErr);
          setQueryError(
            t('Preprocessing failed — check your regex pattern for syntax errors.'),
          );
        }
      } else {
        // Standard aggregated path: let SQLite handle grouping.
        const rows = await db.select<AggRow[]>(built.sql, [...built.params]);
        setChartPoints(mapToChartPoints(rows, axisConfig));
      }
    } catch (err) {
      reportError(t('The chart could not be calculated'), err);
      setQueryError(
        t('Query failed — check your column selection and mapping configuration.'),
      );
    } finally {
      setIsQuerying(false);
    }
  }, [selectedId, axisConfig, datasets]);

  // The dashboard entry first: it may hold changes from another device.
  const loadConfig = useCallback(async (datasetId: string) => {
    let config = DEFAULT_AXIS_CONFIG;
    try {
      const saved = (await listDashboards(toolInstanceId)).find((d) => d.datasetId === datasetId);
      const rows = await getWorkspaceDB().select<{ axis_config: string | null }[]>(
        `SELECT axis_config FROM analytics_datasets WHERE id = ? LIMIT 1`,
        [datasetId],
      );
      const raw = rows[0]?.axis_config;
      const source = saved?.config ?? (raw ? (JSON.parse(raw) as object) : null);
      if (source) config = normalizeAxisConfig({ ...DEFAULT_AXIS_CONFIG, ...source } as AxisConfig);
      // A new dataset gets its dashboard at once, so that other devices see it.
      const name = rows.length ? await nameOf(datasetId) : null;
      if (!saved && name !== null && toolInstanceId) {
        await saveDashboard(toolInstanceId, datasetId, name, config);
      }
    } catch (err) {
      reportError(t('The chart settings could not be loaded'), err);
    }
    return config;
  }, [toolInstanceId]);

  const saveConfig = useCallback(async (datasetId: string, config: AxisConfig) => {
    try {
      await getWorkspaceDB().execute(`UPDATE analytics_datasets SET axis_config = ? WHERE id = ?`, [
        JSON.stringify(config),
        datasetId,
      ]);
      const name = await nameOf(datasetId);
      if (toolInstanceId && name !== null) await saveDashboard(toolInstanceId, datasetId, name, config);
    } catch (err) {
      reportError(t('The chart settings were not saved'), err);
    }
  }, [toolInstanceId]);

  const [reloads, setReloads] = useState(0);
  // Reset chart state and load the saved config when the selected dataset changes.
  useEffect(() => {
    let stale = false;
    setAxisConfig(DEFAULT_AXIS_CONFIG);
    setChartPoints([]);
    setQueryError(null);
    lastSavedConfigRef.current = null; // block saves until the config is loaded
    if (selectedId) {
      void loadConfig(selectedId).then((config) => {
        if (stale) return;
        lastSavedConfigRef.current = JSON.stringify(config);
        setAxisConfig(config);
      });
    }
    return () => {
      stale = true;
      pendingSave.current?.();
    };
  }, [selectedId, loadConfig, reloads]);

  // Debounce-save the axis config whenever the user changes it.
  useEffect(() => {
    if (!selectedId || lastSavedConfigRef.current === null) return;
    const configJson = JSON.stringify(axisConfig);
    if (configJson === lastSavedConfigRef.current) return; // no real change
    const save = (): void => {
      clearTimeout(timer);
      pendingSave.current = null;
      lastSavedConfigRef.current = configJson;
      void saveConfig(selectedId, axisConfig);
    };
    const timer = setTimeout(save, 500);
    pendingSave.current = save;
    return () => clearTimeout(timer);
  }, [axisConfig, selectedId, saveConfig]);

  // Fire aggregation whenever runQuery reference updates (dataset or config changed)
  useEffect(() => {
    void runQuery();
  }, [runQuery]);

  const selected = datasets.find((d) => d.id === selectedId) ?? null;
  const selectedHeaders = selected ? parseHeaders(selected.headers) : [];
  // Dashboards from another device, whose rows are not here.
  const elsewhere = dashboards.filter((d) => !datasets.some((set) => set.id === d.datasetId));
  const missing = elsewhere.find((d) => d.datasetId === selectedId) ?? null;

  const failed = { error: t("The change couldn't be saved. Please try again.") };

  const select = (id: string): void => {
    pendingSave.current?.();
    setMetricId(null);
    setSelectedId(id);
  };

  const rename = async (id: string, name: string): Promise<void> => {
    const next = (await promptText({ title: t('Rename'), value: name, confirm: t('Save') }))?.trim();
    if (!next || next === name) return;
    await run(() => renameDataset(id, next), failed);
    await loadDatasets();
  };

  const remove = async (id: string, name: string): Promise<void> => {
    const ok = await confirmAction({
      title: t('Delete {{name}}?', { name }),
      description: t('The imported rows are removed from this device and the dashboard is deleted on all devices. This cannot be undone.'),
      confirm: t('Delete'),
    });
    if (!ok) return;
    pendingSave.current = null;
    if (selectedId === id) setSelectedId(null);
    await run(() => deleteDataset(id), failed);
    await loadDatasets();
  };

  const reimport = async (id: string): Promise<void> => {
    const path = await pickDataFile();
    if (!path) return;
    pendingSave.current?.();
    await run(
      async () => {
        const temporary = crypto.randomUUID();
        try {
          await importDataset(path, temporary);
          const [next] = await getWorkspaceDB().select<{ headers: string }[]>(
            `SELECT headers FROM analytics_datasets WHERE id = ?`,
            [temporary],
          );
          const before = datasets.find((d) => d.id === id);
          if (before && next) {
            const config = remapColumns(
              axisConfig,
              parseHeaders(before.headers),
              parseHeaders(next.headers),
            );
            await replaceRows(id, temporary);
            await saveConfig(id, config);
          }
        } finally {
          // Removes what a failed import left behind; nothing after a finished one.
          await getWorkspaceDB().execute(`DELETE FROM analytics_raw_records WHERE dataset_id = ?`, [temporary]);
          await getWorkspaceDB().execute(`DELETE FROM analytics_datasets WHERE id = ?`, [temporary]);
        }
      },
      { error: t('The file was not imported') },
    );
    await loadDatasets();
    setReloads((n) => n + 1);
  };

  /** Import the file of a dashboard that came from another device. */
  const importFor = async (dashboard: Dashboard): Promise<void> => {
    const path = await pickDataFile();
    if (!path) return;
    await run(
      async () => {
        await importDataset(path, dashboard.datasetId);
        await getWorkspaceDB().execute(`UPDATE analytics_datasets SET name = ? WHERE id = ?`, [
          dashboard.name,
          dashboard.datasetId,
        ]);
      },
      { error: t('The file was not imported') },
    );
    await loadDatasets();
    setReloads((n) => n + 1);
  };

  return (
    <div className="flex flex-1 min-h-0 flex-col overflow-hidden">
    <ToolToolbar
      instances={{ toolId: 'analytics', instanceId: toolInstanceId }}
      primaryAction={{ label: t('Import file'), onClick: () => importRef.current?.() }}
    />
    <div className="flex flex-1 min-h-0 overflow-hidden bg-background">
      {/* ── Sidebar: dataset list ─────────────────────────────────────────── */}
      <aside className="w-60 flex-shrink-0 border-r border-border flex flex-col">
        <div className="flex items-center justify-between px-4 py-3 border-b border-border">
          <span className="text-sm font-semibold text-foreground">{t('Datasets')}</span>
        </div>

        {loadError ? (
          <p className="px-4 py-4 text-xs text-destructive">{loadError}</p>
        ) : datasets.length === 0 && elsewhere.length === 0 ? (
          <p className="px-4 py-6 text-xs text-muted-foreground text-center leading-relaxed">
            {t('No datasets yet.')}
            <br />
            {t('Import a CSV file to get started.')}
          </p>
        ) : (
          <ul className="flex-1 overflow-y-auto py-1">
            {datasets.map((ds) => {
              const colCount = parseHeaders(ds.headers).length;
              return (
                <li key={ds.id}>
                  <button
                    type="button"
                    onClick={() => select(ds.id)}
                    className={cn(
                      'w-full text-left px-4 py-2.5 transition-colors',
                      selectedId === ds.id
                        ? 'bg-accent text-accent-foreground'
                        : 'hover:bg-accent/50 text-foreground',
                    )}
                  >
                    <div className="text-sm font-medium truncate">{ds.name}</div>
                    <div className="text-xs text-muted-foreground mt-0.5">
                      {formatNumber(ds.row_count)}{' '}{t('rows · {{colCount}} cols', { colCount })}
                    </div>
                  </button>
                </li>
              );
            })}
            {elsewhere.map((d) => (
              <li key={d.entityId}>
                <button
                  type="button"
                  onClick={() => select(d.datasetId)}
                  className={cn(
                    'w-full px-4 py-2.5 text-left transition-colors',
                    selectedId === d.datasetId ? 'bg-accent text-accent-foreground' : 'text-foreground hover:bg-accent/50',
                  )}
                >
                  <div className="truncate text-sm font-medium">{d.name}</div>
                  <div className="mt-0.5 text-xs text-muted-foreground">{t('Data is on another device')}</div>
                </button>
              </li>
            ))}
          </ul>
        )}

        {/*
          Import zone — CSVImportZone triggers native file picker and
          streams the CSV via the Rust command off the UI thread.
        */}
        <div className="border-t border-border py-1">
          <p className="px-4 py-1 text-sm font-semibold text-foreground">{t('App data')}</p>
          {metrics.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => {
                setSelectedId(null);
                setMetricId(m.id);
              }}
              className={cn(
                'w-full px-4 py-1.5 text-left text-sm transition-colors',
                metricId === m.id ? 'bg-accent text-accent-foreground' : 'text-foreground hover:bg-accent/50',
              )}
            >
              {m.label}
            </button>
          ))}
        </div>

        <div className="border-t border-border p-3">
          <CSVImportZone
            importRef={importRef}
            onComplete={(id) => void loadDatasets().then(() => select(id))}
          />
        </div>
      </aside>

      {/* ── Main panel ───────────────────────────────────────────────────── */}
      <main className="flex-1 flex flex-col overflow-hidden">
        {metric ? (
          <MetricChart key={`${metric.id}-${activeWorkspaceId}`} metric={metric} />
        ) : (
          <>
        {selected ? (
          <>
            {/* Dataset header */}
            <div className="flex items-center gap-4 px-6 py-3 border-b border-border">
              <div className="min-w-0">
                <h2 className="text-sm font-semibold text-foreground truncate">
                  {selected.name}
                </h2>
                <p className="text-xs text-muted-foreground mt-0.5">
                  {formatNumber(selected.row_count)}{' '}{t('rows · {{count}} columns · imported', { count: selectedHeaders.length })}
                  {localDateKey(new Date(selected.created_at))}
                </p>
              </div>
              <div className="ml-auto flex gap-1">
                <IconButton label={t('Rename {{name}}', { name: selected.name })} onClick={() => void rename(selected.id, selected.name)}>
                  <Pencil className="h-4 w-4" aria-hidden />
                </IconButton>
                <IconButton label={t('Import again')} onClick={() => void reimport(selected.id)}>
                  <RefreshCw className="h-4 w-4" aria-hidden />
                </IconButton>
                <IconButton label={t('Delete {{name}}', { name: selected.name })} onClick={() => void remove(selected.id, selected.name)}>
                  <Trash2 className="h-4 w-4" aria-hidden />
                </IconButton>
              </div>
            </div>

            {/* Column header chips */}
            <div className="px-6 py-3 border-b border-border overflow-x-auto">
              <div className="flex flex-wrap gap-1.5">
                {selectedHeaders.map((h) => (
                  <span
                    key={h}
                    className="inline-flex items-center px-2 py-0.5 rounded bg-muted text-xs text-muted-foreground font-mono"
                  >
                    {h}
                  </span>
                ))}
              </div>
            </div>

            {/* Axis configuration strip */}
            <AxisConfigurator
              headers={selectedHeaders}
              value={axisConfig}
              onChange={setAxisConfig}
            />

            {cutOff && <p className="px-6 pt-2 text-xs text-amber-700 dark:text-amber-400">{cutOff}</p>}

            {/* Chart area */}
            <div className="flex-1 overflow-hidden">
              {isQuerying ? (
                <div className="h-full flex items-center justify-center">
                  <p className="text-sm text-muted-foreground">{t('Computing…')}</p>
                </div>
              ) : queryError !== null ? (
                <div className="h-full flex items-center justify-center px-8">
                  <p className="text-sm text-destructive text-center">{queryError}</p>
                </div>
              ) : axisConfig.xCol === null || !axisConfig.ySeries.some((s) => s.colId !== null) ? (
                <div className="h-full flex items-center justify-center">
                  <p className="text-sm text-muted-foreground">
                    {t('Select at least one Y series metric above to render a chart.')}
                  </p>
                </div>
              ) : chartPoints.length === 0 ? (
                <div className="h-full flex items-center justify-center">
                  <p className="text-sm text-muted-foreground">
                    {t('No data returned for the current selection.')}
                  </p>
                </div>
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart
                    data={chartPoints}
                    margin={{ top: 20, right: 24, bottom: 28, left: 8 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="rgba(128,128,128,0.2)" />
                    <XAxis dataKey="x" tick={{ fontSize: 12 }} />
                    <YAxis
                      yAxisId="primary"
                      orientation="left"
                      tick={{ fontSize: 12 }}
                    />
                    <Tooltip />
                    <Legend />
                    {/* Step 4.4 & 4.5 — polymorphic series loop */}
                    {axisConfig.ySeries.map((s, i) => {
                      if (s.colId === null) return null;
                      const dataKey = `y_${i}`;
                      const name = `${s.agg}(${selectedHeaders[s.colId] ?? String(s.colId)})`;
                      if (s.drawType === 'bar') {
                        return (
                          <Bar
                            key={i}
                            yAxisId="primary"
                            dataKey={dataKey}
                            name={name}
                            fill={s.fillHex}
                            maxBarSize={60}
                          />
                        );
                      }
                      if (s.drawType === 'area') {
                        return (
                          <Area
                            key={i}
                            yAxisId="primary"
                            type="monotone"
                            dataKey={dataKey}
                            name={name}
                            fill={s.fillHex}
                            stroke={s.fillHex}
                            strokeWidth={2}
                          />
                        );
                      }
                      return (
                        <Line
                          key={i}
                          yAxisId="primary"
                          type="monotone"
                          dataKey={dataKey}
                          name={name}
                          stroke={s.fillHex}
                          strokeWidth={2}
                          dot={false}
                        />
                      );
                    })}
                  </ComposedChart>
                </ResponsiveContainer>
              )}
            </div>
          </>
        ) : missing ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-8 text-center">
            <h2 className="text-sm font-semibold text-foreground">{missing.name}</h2>
            <p className="max-w-md text-sm text-muted-foreground">
              {t('The data of this dashboard is only on the device that imported it. Import the same file here to see the chart.')}
            </p>
            <div className="flex gap-2">
              <button type="button" className="rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground" onClick={() => void importFor(missing)}>
                {t('Import file')}
              </button>
              <button type="button" className="rounded-md border border-border px-3 py-2 text-sm" onClick={() => void remove(missing.datasetId, missing.name)}>
                {t('Delete')}
              </button>
            </div>
          </div>
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center gap-2 text-center px-8">
            <p className="text-sm text-muted-foreground">
              {datasets.length === 0
                ? t('Use the import button to load a CSV file.')
                : t('Select a dataset from the sidebar.')}
            </p>
          </div>
        )}
          </>
        )}
      </main>
    </div>
    </div>
  );
}
