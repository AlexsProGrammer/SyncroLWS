import { beforeEach, describe, expect, it } from 'vitest';
import { useNav } from './navStore';

describe('history of views and entries', () => {
  beforeEach(() => useNav.getState().reset());

  it('goes back and forward through views and opened entries', () => {
    const nav = useNav.getState;
    nav().go('tasks');
    nav().visit('e1');
    nav().go('notes');

    nav().back();
    expect(nav().view).toBe('tasks');
    expect(nav().entry).toBe('e1');
    nav().back();
    expect(nav().entry).toBeNull();
    nav().back();
    expect(nav().view).toBe('today');
    expect(nav().canBack()).toBe(false);

    nav().forward();
    expect(nav().view).toBe('tasks');
  });

  it('drops the forward history on a new step, and ignores repeats', () => {
    const nav = useNav.getState;
    nav().go('tasks');
    nav().go('tasks');
    nav().back();
    expect(nav().view).toBe('today');
    nav().go('notes');
    expect(nav().canForward()).toBe(false);
  });

  it('does not add a step for closing an entry', () => {
    const nav = useNav.getState;
    nav().visit('e1');
    nav().closed();
    expect(nav().entry).toBeNull();
    nav().back();
    expect(nav().view).toBe('today');
    expect(nav().entry).toBeNull();
    expect(nav().canBack()).toBe(false);
  });
});
