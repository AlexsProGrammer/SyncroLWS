/** Time reports with filters, charts and export. The only place for reports. */
import * as React from 'react';
import { Download, FileText } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { jsPDF } from 'jspdf';
import { earnedCents, filterLogs, grouped, loadReport, periodRange, stepFor, toCsv, totals, type ReportLog, type ReportPeriod } from '@/core/time/report';
import { useEntityEvents } from '@/ui/hooks/useEntityEvents';
import { reportError } from '@/core/feedback';
import { t } from '@/i18n';
import { formatDate, formatMoney, formatNumber, formatTime } from '@/i18n/format';
import { usePrefs } from '@/store/prefsStore';
import { formatDuration } from '@/lib/duration';
import { parseDateKey } from '@/lib/date';
import { Button } from '@/ui/components/button';

const field = 'h-8 rounded-md border border-border bg-background px-2 text-xs';
const hours = (seconds: number): number => Math.round((seconds / 3600) * 100) / 100;
const decimal = (n: number): string => formatNumber(n, { maximumFractionDigits: 2, useGrouping: false });

export function Reports(): React.ReactElement {
  const [period, setPeriod] = React.useState<ReportPeriod | 'custom'>('this-month');
  const [range, setRange] = React.useState(() => periodRange('this-month'));
  const [project, setProject] = React.useState<string | null>(null);
  const [tag, setTag] = React.useState('');
  const [billable, setBillable] = React.useState('');
  const [all, setAll] = React.useState<ReportLog[]>([]);

  const load = React.useCallback(async () => {
    try {
      setAll(await loadReport(range.from, range.to));
    } catch (err) {
      reportError(t('The report could not be loaded'), err);
    }
  }, [range]);
  React.useEffect(() => void load(), [load]);
  useEntityEvents(load, { aspectType: 'time_log' });

  const logs = filterLogs(all, {
    ...range,
    project: project ?? undefined,
    tag: tag || undefined,
    billable: billable ? billable === 'yes' : undefined,
  });
  const sum = totals(logs);
  const step = stepFor(range.from, range.to);
  const chart = grouped(logs, step).map((g) => ({
    label:
      step === 'month'
        ? formatDate(parseDateKey(`${g.key}-01`), { month: 'short', year: '2-digit' })
        : formatDate(parseDateKey(g.key), { day: 'numeric', month: 'short' }),
    total: hours(g.seconds),
    billable: hours(g.billableSeconds),
  }));
  const byProject = [...logs.reduce((m, l) => m.set(l.project, (m.get(l.project) ?? 0) + l.seconds), new Map<string, number>())].sort((a, b) => b[1] - a[1]);
  const projects = [...new Set([...all.map((l) => l.project), ...(project === null ? [] : [project])])].sort();
  const tags = [...new Set([...all.flatMap((l) => l.tags), ...(tag ? [tag] : [])])].sort();
  const fileName = `time-report-${range.from}-${range.to}`;

  const choosePeriod = (value: ReportPeriod | 'custom'): void => {
    setPeriod(value);
    if (value !== 'custom') setRange(periodRange(value));
  };

  const exportCsv = (): void => {
    const currency = usePrefs.getState().currency;
    const csv = toCsv(logs, {
      headers: [t('Date'), t('Start'), t('End'), t('Duration (h)'), t('Description'), t('Project'), t('Tags'), t('Billable'), t('Rate ({{currency}}/h)', { currency }), t('Cost ({{currency}})', { currency })],
      date: (iso) => formatDate(iso),
      time: (iso) => formatTime(iso),
      number: decimal,
      yes: t('Yes'),
      no: t('No'),
    });
    // The mark at the start tells spreadsheets that this is UTF-8.
    const url = URL.createObjectURL(new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8;' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${fileName}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const exportPdf = (): void => {
    const doc = new jsPDF();
    doc.setFontSize(16);
    doc.text(t('Time Tracking Report'), 14, 20);
    doc.setFontSize(10);
    const days = `${formatDate(parseDateKey(range.from))} – ${formatDate(parseDateKey(range.to))}`;
    doc.text(t('Period: {{period}} | Generated: {{date}}', { period: days, date: formatDate(new Date()) }), 14, 28);
    doc.text(t('Total time: {{time}}', { time: formatDuration(sum.seconds) }), 14, 40);
    doc.text(t('Billable time: {{time}}', { time: formatDuration(sum.billableSeconds) }), 14, 46);
    doc.text(t('Total earnings: {{amount}}', { amount: formatMoney(sum.cents) }), 14, 52);
    doc.text(t('Entries: {{n}}', { n: sum.count }), 14, 58);

    const widths = [22, 16, 16, 14, 50, 32, 16, 18];
    let y = 70;
    const line = (cells: string[]): void => {
      if (y > 280) {
        doc.addPage();
        y = 20;
      }
      let x = 14;
      cells.forEach((text, i) => {
        doc.text(text, x, y);
        x += widths[i]!;
      });
      y += 5;
    };
    doc.setFontSize(8);
    doc.setFont('helvetica', 'bold');
    line([t('Date'), t('Start'), t('End'), t('Hours'), t('Description'), t('Project'), t('Billable'), t('Cost')]);
    doc.setFont('helvetica', 'normal');
    for (const l of logs) {
      line([
        formatDate(l.start),
        formatTime(l.start),
        l.end ? formatTime(l.end) : '—',
        decimal(l.seconds / 3600),
        l.title.slice(0, 35),
        l.project.slice(0, 20),
        l.billable ? t('Yes') : t('No'),
        l.billable ? formatMoney(earnedCents(l)) : '—',
      ]);
    }
    doc.save(`${fileName}.pdf`);
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label={t('Period')} className={field} value={period} onChange={(e) => choosePeriod(e.target.value as ReportPeriod | 'custom')}>
          <option value="this-week">{t('This week')}</option>
          <option value="last-week">{t('Last week')}</option>
          <option value="this-month">{t('This month')}</option>
          <option value="last-month">{t('Last month')}</option>
          <option value="this-year">{t('This year')}</option>
          <option value="custom">{t('Own period')}</option>
        </select>
        {period === 'custom' &&
          (['from', 'to'] as const).map((edge) => (
            <input
              key={edge}
              type="date"
              aria-label={edge === 'from' ? t('First day') : t('Last day')}
              className={field}
              value={range[edge]}
              onChange={(e) => {
                const value = e.target.value;
                if (!value || value < '1000') return;
                setRange((r) => (edge === 'from' ? { from: value, to: value > r.to ? value : r.to } : { from: value < r.from ? value : r.from, to: value }));
              }}
            />
          ))}
        <select
          aria-label={t('Project')}
          className={field}
          value={project === null ? 'all' : `p:${project}`}
          onChange={(e) => setProject(e.target.value === 'all' ? null : e.target.value.slice(2))}
        >
          <option value="all">{t('All projects')}</option>
          {projects.map((p) => (
            <option key={p} value={`p:${p}`}>
              {p || t('No project')}
            </option>
          ))}
        </select>
        <select aria-label={t('Tag')} className={field} value={tag} onChange={(e) => setTag(e.target.value)}>
          <option value="">{t('All tags')}</option>
          {tags.map((name) => (
            <option key={name} value={name}>
              #{name}
            </option>
          ))}
        </select>
        <select aria-label={t('Billable')} className={field} value={billable} onChange={(e) => setBillable(e.target.value)}>
          <option value="">{t('Billable and not billable')}</option>
          <option value="yes">{t('Billable')}</option>
          <option value="no">{t('Not billable')}</option>
        </select>
        <div className="flex-1" />
        <Button variant="outline" size="sm" onClick={exportCsv} className="h-8 text-xs">
          <Download className="mr-1.5 h-3.5 w-3.5" aria-hidden />
          CSV
        </Button>
        <Button variant="outline" size="sm" onClick={exportPdf} className="h-8 text-xs">
          <FileText className="mr-1.5 h-3.5 w-3.5" aria-hidden />
          PDF
        </Button>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          [t('Total Time'), formatDuration(sum.seconds)],
          [t('Billable'), formatDuration(sum.billableSeconds)],
          [t('Earnings'), formatMoney(sum.cents)],
          [t('Entries'), formatNumber(sum.count)],
        ].map(([label, value]) => (
          <div key={label} className="rounded-lg border border-border bg-card px-3 py-2.5">
            <p className="text-xs font-medium uppercase tracking-widest text-muted-foreground">{label}</p>
            <p className="mt-0.5 font-mono text-lg font-semibold">{value}</p>
          </div>
        ))}
      </div>

      {logs.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">{t('No data for this period')}</p>
      ) : (
        <>
          <div className="rounded-lg border border-border bg-card p-4">
            <ResponsiveContainer width="100%" height={240}>
              <BarChart data={chart}>
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                <XAxis dataKey="label" tick={{ fontSize: 12 }} />
                <YAxis tick={{ fontSize: 12 }} unit="h" />
                <Tooltip formatter={(v) => `${formatNumber(Number(v))} h`} />
                <Bar dataKey="total" name={t('Total')} fill="#6366f1" radius={[3, 3, 0, 0]} />
                <Bar dataKey="billable" name={t('Billable')} fill="#22c55e" radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <table className="w-full text-sm">
            <caption className="mb-1 text-left text-xs font-semibold text-muted-foreground">{t('By Project')}</caption>
            <tbody>
              {byProject.map(([name, seconds]) => (
                <tr key={name} className="border-b border-border/60">
                  <td className="py-1">{name || t('No project')}</td>
                  <td className="py-1 text-right font-mono text-xs">{formatDuration(seconds)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
