/** Time reports: the logs of a period, filtered, summed and as CSV. */
import { listByAspect } from '@/core/entityStore';
import { loadTree, listProjects, projectIn } from '@/core/projects';
import { addDays, localDateKey, parseDateKey, weekKey } from '@/lib/date';
import type { TimeLogAspectData } from '@syncrohws/shared-types';

export interface ReportLog {
  title: string;
  start: string;
  end: string | null;
  seconds: number;
  project: string;
  tags: string[];
  billable: boolean;
  rateCents: number;
}

export interface ReportFilter {
  /** First and last day, both included. An entry counts on the day it starts. */
  from: string;
  to: string;
  project?: string;
  tag?: string;
  billable?: boolean;
}

export type ReportPeriod = 'this-week' | 'last-week' | 'this-month' | 'last-month' | 'this-year';

export function periodRange(period: ReportPeriod, now = new Date()): { from: string; to: string } {
  const [y, m] = [now.getFullYear(), now.getMonth()];
  const day = (date: Date) => localDateKey(date);
  if (period === 'this-year') return { from: day(new Date(y, 0, 1)), to: day(new Date(y, 11, 31)) };
  if (period === 'this-month') return { from: day(new Date(y, m, 1)), to: day(new Date(y, m + 1, 0)) };
  if (period === 'last-month') return { from: day(new Date(y, m - 1, 1)), to: day(new Date(y, m, 0)) };
  const monday = parseDateKey(weekKey(now));
  const first = period === 'last-week' ? addDays(monday, -7) : monday;
  return { from: day(first), to: day(addDays(first, 6)) };
}

/** Every finished log in the period, oldest first. */
export async function loadReport(from: string, to: string): Promise<ReportLog[]> {
  const rows = await listByAspect('time_log', {
    from: parseDateKey(from).toISOString(),
    to: addDays(parseDateKey(to), 1).toISOString(),
    orderBy: { field: 'start' },
  });
  const tree = await loadTree();
  const names = new Map((await listProjects()).map((p) => [p.id, p.title]));
  return rows.flatMap(({ core, aspect }) => {
    const data = aspect.data as Partial<TimeLogAspectData>;
    if (!data.start || data.duration_seconds == null) return [];
    const linked = projectIn(tree, core.id);
    return [
      {
        title: core.title,
        start: data.start,
        end: data.end ?? null,
        seconds: data.duration_seconds,
        project: (linked && names.get(linked)) || data.project || '',
        tags: core.tags.filter((tag) => !tag.startsWith('bucket:')),
        billable: data.billable ?? false,
        rateCents: data.hourly_rate_cents ?? 0,
      },
    ];
  });
}

export const filterLogs = (logs: ReportLog[], filter: ReportFilter): ReportLog[] =>
  logs.filter(
    (log) =>
      (filter.project === undefined || log.project === filter.project) &&
      (!filter.tag || log.tags.includes(filter.tag)) &&
      (filter.billable === undefined || log.billable === filter.billable),
  );

export const earnedCents = (log: ReportLog): number =>
  log.billable ? Math.round((log.seconds * log.rateCents) / 3600) : 0;

export function totals(logs: ReportLog[]) {
  return logs.reduce(
    (sum, log) => ({
      seconds: sum.seconds + log.seconds,
      billableSeconds: sum.billableSeconds + (log.billable ? log.seconds : 0),
      cents: sum.cents + earnedCents(log),
      count: sum.count + 1,
    }),
    { seconds: 0, billableSeconds: 0, cents: 0, count: 0 },
  );
}

export type Step = 'day' | 'week' | 'month';

export const stepFor = (from: string, to: string): Step => {
  const days = (parseDateKey(to).getTime() - parseDateKey(from).getTime()) / 86_400_000;
  return days <= 31 ? 'day' : days <= 120 ? 'week' : 'month';
};

/** Seconds per day, week (its Monday) or month (`YYYY-MM`), oldest first. */
export function grouped(logs: ReportLog[], step: Step): { key: string; seconds: number; billableSeconds: number }[] {
  const out = new Map<string, { seconds: number; billableSeconds: number }>();
  for (const log of logs) {
    const start = new Date(log.start);
    const key = step === 'week' ? weekKey(start) : localDateKey(start).slice(0, step === 'month' ? 7 : 10);
    const sum = out.get(key) ?? { seconds: 0, billableSeconds: 0 };
    sum.seconds += log.seconds;
    if (log.billable) sum.billableSeconds += log.seconds;
    out.set(key, sum);
  }
  return [...out].map(([key, sum]) => ({ key, ...sum }));
}

/** A cell of a spreadsheet. A leading `=`, `+`, `-` or `@` would be run as a formula. */
const cell = (value: string): string => `"${(/^[=+\-@\t\r]/.test(value) ? `'${value}` : value).replace(/"/g, '""')}"`;

export interface CsvFormat {
  headers: string[];
  date: (iso: string) => string;
  time: (iso: string) => string;
  number: (value: number) => string;
  yes: string;
  no: string;
}

export function toCsv(logs: ReportLog[], format: CsvFormat): string {
  // Where the comma is the decimal sign, spreadsheets expect semicolons.
  const separator = format.number(0.5).includes(',') ? ';' : ',';
  const rows = logs.map((log) => [
    cell(format.date(log.start)),
    cell(format.time(log.start)),
    cell(log.end ? format.time(log.end) : ''),
    format.number(log.seconds / 3600),
    cell(log.title),
    cell(log.project),
    cell(log.tags.join(' ')),
    cell(log.billable ? format.yes : format.no),
    log.rateCents ? format.number(log.rateCents / 100) : '',
    format.number(earnedCents(log) / 100),
  ]);
  return [format.headers.map(cell), ...rows].map((row) => row.join(separator)).join('\n');
}
