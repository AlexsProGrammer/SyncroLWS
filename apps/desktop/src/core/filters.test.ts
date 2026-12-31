import { describe, expect, it, vi } from 'vitest';
import { applyFilters, isFiltered, NO_FILTERS, type FilterFacts } from './filters';

const rows: (FilterFacts & { id: string })[] = [
  { id: 'a', text: 'Write report', tags: ['work'], project: 'p1', status: 'todo', date: '2026-12-31T09:00:00' },
  { id: 'b', text: 'Buy milk', tags: [], project: null, status: 'done', date: '2026-12-01T09:00:00' },
  { id: 'c', text: 'Plan holiday', tags: ['home'], project: null, status: 'todo', date: null },
];
const ids = (filters: Partial<typeof NO_FILTERS>) =>
  applyFilters(rows, { ...NO_FILTERS, ...filters }, (r) => r).map((r) => r.id);

describe('filters', () => {
  it('keeps everything without filters', () => {
    expect(ids({})).toEqual(['a', 'b', 'c']);
    expect(isFiltered(NO_FILTERS)).toBe(false);
  });

  it('combines text, tag, project, status and date', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-31T12:00:00'));
    expect(ids({ text: 'REPORT' })).toEqual(['a']);
    expect(ids({ tag: 'home' })).toEqual(['c']);
    expect(ids({ project: 'p1' })).toEqual(['a']);
    expect(ids({ status: 'done' })).toEqual(['b']);
    expect(ids({ date: 'today' })).toEqual(['a']);
    expect(ids({ date: 'month' })).toEqual(['a', 'b']);
    expect(ids({ date: 'none' })).toEqual(['c']);
    expect(ids({ status: 'todo', tag: 'work' })).toEqual(['a']);
    vi.useRealTimers();
  });
});
