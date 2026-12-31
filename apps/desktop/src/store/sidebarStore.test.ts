import { describe, expect, it } from 'vitest';
import { arrangeTools, useSidebar } from './sidebarStore';

const tools = ['a', 'b', 'c', 'd'].map((id) => ({ id }));
const ids = (list: { id: string }[]) => list.map((t) => t.id);

describe('sidebar arrangement', () => {
  it('puts pinned first, then groups by name, then the rest; hidden apart', () => {
    const out = arrangeTools(tools, { pinned: ['c'], hidden: ['d'], groups: { b: 'Study', c: 'Study' } });
    expect(ids(out.pinned)).toEqual(['c']);
    expect(out.groups.map((g) => [g.name, ids(g.items)])).toEqual([['Study', ['b']]]);
    expect(ids(out.rest)).toEqual(['a']);
    expect(ids(out.hidden)).toEqual(['d']);
  });

  it('keeps the width within limits', () => {
    useSidebar.getState().setWidth(50);
    expect(useSidebar.getState().width).toBe(180);
    useSidebar.getState().setWidth(900);
    expect(useSidebar.getState().width).toBe(400);
  });
});
