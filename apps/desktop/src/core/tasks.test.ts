import { describe, expect, it } from 'vitest';
import { DEFAULT_COLUMNS, newColumn } from './columns';
import { ORDER_GAP, endOfList, isTaskDone, placeAt, syncTask } from './tasks';

const review = newColumn('Review');
const columns = [...DEFAULT_COLUMNS, review];

describe('status and column', () => {
  it('moving a card to Done completes the task, and back reopens it', () => {
    expect(syncTask(columns, { status: 'todo', column_id: 'todo' }, { column_id: 'done' })).toEqual({ column_id: 'done', status: 'done' });
    expect(syncTask(columns, { status: 'done', column_id: 'done' }, { column_id: 'todo' })).toMatchObject({ status: 'todo' });
    expect(syncTask(columns, { status: 'done', column_id: 'done' }, { column_id: review.id })).toMatchObject({ status: 'todo' });
  });

  it('completing a task moves the card, reopening moves it back', () => {
    expect(syncTask(columns, { status: 'todo', column_id: 'todo' }, { status: 'done' })).toEqual({ status: 'done', column_id: 'done' });
    expect(syncTask(columns, { status: 'done', column_id: 'done' }, { status: 'todo' })).toMatchObject({ column_id: 'todo' });
  });

  it('uses the status a column was given', () => {
    const shipped = { ...review, status: 'done' as const };
    expect(syncTask([...DEFAULT_COLUMNS, shipped], { status: 'todo', column_id: 'todo' }, { column_id: shipped.id })).toMatchObject({ status: 'done' });
  });

  it('leaves the column of a status that no column stands for', () => {
    expect(syncTask(columns, { status: 'todo', column_id: 'todo' }, { status: 'cancelled' })).toEqual({ status: 'cancelled' });
  });

  it('says what is done', () => {
    expect(isTaskDone({ status: 'done', column_id: 'x' })).toBe(true);
    expect(isTaskDone({ column_id: 'done' })).toBe(true);
    expect(isTaskDone({ status: 'in_progress', column_id: 'done' })).toBe(false);
  });
});

describe('order in a column', () => {
  const rows = (...orders: number[]) => orders.map((sort_order, i) => ({ id: `t${i}`, sort_order }));

  it('saves only the moved card while there is room', () => {
    expect(placeAt(rows(1024, 2048), 'm', 1)).toEqual([{ id: 'm', sort_order: 1536 }]);
    expect(placeAt(rows(1024, 2048), 'm', 0)).toEqual([{ id: 'm', sort_order: 0 }]);
    expect(placeAt(rows(1024, 2048), 'm', 2)).toEqual([{ id: 'm', sort_order: 3072 }]);
    expect(placeAt([], 'm', 0)).toEqual([{ id: 'm', sort_order: ORDER_GAP }]);
  });

  it('numbers the column again when there is none', () => {
    expect(placeAt(rows(0, 0), 'm', 1)).toEqual([
      { id: 't0', sort_order: 1024 },
      { id: 'm', sort_order: 2048 },
      { id: 't1', sort_order: 3072 },
    ]);
  });

  it('adds new cards at the end', () => {
    expect(endOfList(rows(0, 2048))).toBe(2048 + ORDER_GAP);
    expect(endOfList([])).toBe(ORDER_GAP);
  });
});
