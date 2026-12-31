/** Which view is shown, and back and forward through views and opened entries. */
import { create } from 'zustand';

export interface Place {
  /** 'today', 'search', 'settings', 'trash' or the id of a tool instance. */
  view: string;
  /** The entry open in the detail view. */
  entry: string | null;
}

interface NavState extends Place {
  past: Place[];
  future: Place[];
  go: (view: string) => void;
  /** An entry was opened. */
  visit: (entry: string) => void;
  /** The detail view was closed: no step of its own. */
  closed: () => void;
  back: () => void;
  forward: () => void;
  canBack: () => boolean;
  canForward: () => boolean;
  reset: () => void;
}

const LIMIT = 50;
const START: Place = { view: 'today', entry: null };
const same = (a: Place, b: Place) => a.view === b.view && a.entry === b.entry;

export const useNav = create<NavState>((set, get) => {
  const step = (next: Place): void => {
    const { view, entry, past } = get();
    if (same(next, { view, entry })) return;
    set({ ...next, past: [...past, { view, entry }].slice(-LIMIT), future: [] });
  };
  return {
    ...START,
    past: [],
    future: [],
    go: (view) => step({ view, entry: null }),
    visit: (entry) => step({ view: get().view, entry }),
    closed: () => {
      const { view, past } = get();
      const last = past[past.length - 1];
      // Closing returns to where the entry was opened from.
      set({ entry: null, past: last && same(last, { view, entry: null }) ? past.slice(0, -1) : past });
    },
    back: () => {
      const { view, entry, past, future } = get();
      const to = past[past.length - 1];
      if (to) set({ ...to, past: past.slice(0, -1), future: [{ view, entry }, ...future] });
    },
    forward: () => {
      const { view, entry, past, future } = get();
      const to = future[0];
      if (to) set({ ...to, past: [...past, { view, entry }], future: future.slice(1) });
    },
    canBack: () => get().past.length > 0,
    canForward: () => get().future.length > 0,
    reset: () => set({ ...START, past: [], future: [] }),
  };
});
