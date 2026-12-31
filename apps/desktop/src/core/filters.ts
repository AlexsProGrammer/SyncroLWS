/** The filters every tool offers, saved per instance on this device. */
import * as React from 'react';
import { startOfLocalDay, addDays, localDateKey } from '@/lib/date';

export type DateFilter = '' | 'today' | 'week' | 'month' | 'none';

export interface Filters {
  text: string;
  tag: string;
  project: string;
  status: string;
  date: DateFilter;
}

export const NO_FILTERS: Filters = { text: '', tag: '', project: '', status: '', date: '' };

export const isFiltered = (f: Filters): boolean => Object.values(f).some(Boolean);

/** What a tool knows about one of its rows. */
export interface FilterFacts {
  text: string;
  tags?: string[];
  project?: string | null;
  status?: string;
  date?: string | null;
}

function inRange(date: string | null | undefined, range: DateFilter): boolean {
  if (!range) return true;
  if (range === 'none') return !date;
  if (!date) return false;
  // The last 1, 7 or 31 days up to the end of today, and nothing that is only planned later.
  const days = range === 'today' ? 0 : range === 'week' ? 6 : 30;
  const from = localDateKey(addDays(startOfLocalDay(), -days));
  const to = localDateKey(new Date());
  const key = localDateKey(new Date(date));
  return key >= from && key <= to;
}

export function applyFilters<T>(rows: T[], filters: Filters, facts: (row: T) => FilterFacts): T[] {
  if (!isFiltered(filters)) return rows;
  const needle = filters.text.trim().toLocaleLowerCase();
  return rows.filter((row) => {
    const f = facts(row);
    return (
      (!needle || f.text.toLocaleLowerCase().includes(needle)) &&
      (!filters.tag || !!f.tags?.includes(filters.tag)) &&
      (!filters.project || f.project === filters.project) &&
      (!filters.status || f.status === filters.status) &&
      inRange(f.date, filters.date)
    );
  });
}

const keyOf = (scope: string) => `syncrolws-filters:${scope}`;

function load(scope: string): Filters {
  try {
    return { ...NO_FILTERS, ...(JSON.parse(localStorage.getItem(keyOf(scope)) ?? '{}') as Partial<Filters>) };
  } catch {
    return NO_FILTERS;
  }
}

/** `scope`: the tool instance, or the tool if it has none. */
export function useFilters(scope: string): [Filters, (patch: Partial<Filters>) => void] {
  const [state, setState] = React.useState(() => ({ scope, filters: load(scope) }));
  if (state.scope !== scope) setState({ scope, filters: load(scope) });
  const set = React.useCallback(
    (patch: Partial<Filters>) =>
      setState((s) => {
        const filters = { ...s.filters, ...patch };
        localStorage.setItem(keyOf(s.scope), JSON.stringify(filters));
        return { ...s, filters };
      }),
    [],
  );
  return [state.filters, set];
}
