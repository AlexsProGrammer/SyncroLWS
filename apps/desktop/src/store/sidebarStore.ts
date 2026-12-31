/**
 * How this person arranged the sidebar. Kept on this device: pinning or hiding
 * a tool must not change what other members of a shared workspace see.
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export const MIN_SIDEBAR_WIDTH = 180;
export const MAX_SIDEBAR_WIDTH = 400;

interface Arrangement {
  pinned: string[];
  hidden: string[];
  /** Tool instance id → group name. */
  groups: Record<string, string>;
}

interface SidebarState extends Arrangement {
  width: number;
  setWidth: (width: number) => void;
  togglePinned: (id: string) => void;
  toggleHidden: (id: string) => void;
  setGroup: (id: string, name: string) => void;
}

const toggle = (list: string[], id: string): string[] =>
  list.includes(id) ? list.filter((x) => x !== id) : [...list, id];

export const useSidebar = create<SidebarState>()(
  persist(
    (set) => ({
      width: 224,
      pinned: [],
      hidden: [],
      groups: {},
      setWidth: (width) =>
        set({ width: Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, Math.round(width))) }),
      togglePinned: (id) => set((s) => ({ pinned: toggle(s.pinned, id) })),
      toggleHidden: (id) => set((s) => ({ hidden: toggle(s.hidden, id) })),
      setGroup: (id, name) =>
        set((s) => {
          const { [id]: _old, ...others } = s.groups;
          return { groups: name.trim() ? { ...others, [id]: name.trim() } : others };
        }),
    }),
    { name: 'syncrolws-sidebar' },
  ),
);

export function arrangeTools<T extends { id: string }>(
  tools: T[],
  { pinned, hidden, groups }: Arrangement,
): { pinned: T[]; groups: { name: string; items: T[] }[]; rest: T[]; hidden: T[] } {
  const shown = tools.filter((t) => !hidden.includes(t.id));
  const unpinned = shown.filter((t) => !pinned.includes(t.id));
  const names = [...new Set(unpinned.map((t) => groups[t.id]).filter((n): n is string => !!n))].sort(
    (a, b) => a.localeCompare(b),
  );
  return {
    pinned: shown.filter((t) => pinned.includes(t.id)),
    groups: names.map((name) => ({ name, items: unpinned.filter((t) => groups[t.id] === name) })),
    rest: unpinned.filter((t) => !groups[t.id]),
    hidden: tools.filter((t) => hidden.includes(t.id)),
  };
}
