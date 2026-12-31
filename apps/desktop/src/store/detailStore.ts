/** The entry shown in the detail view, how it is shown, and the list it is from. */
import * as React from 'react';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export type DetailMode = 'overlay' | 'beside' | 'page';

export const MIN_DETAIL_WIDTH = 380;
export const MAX_DETAIL_WIDTH = 1100;
export const clampWidth = (width: number): number =>
  Math.min(MAX_DETAIL_WIDTH, Math.max(MIN_DETAIL_WIDTH, Math.round(width)));

interface DetailState {
  entityId: string | null;
  tab: string;
  mode: DetailMode;
  width: number;
  /** Ids of the list the current view shows, for “previous” and “next”. */
  list: string[];
  open: (entityId: string, tab?: string) => void;
  close: () => void;
  setMode: (mode: DetailMode) => void;
  setWidth: (width: number) => void;
  setList: (list: string[]) => void;
}

export const useDetail = create<DetailState>()(
  persist(
    (set) => ({
      entityId: null,
      tab: 'general',
      mode: 'overlay',
      width: 576,
      list: [],
      open: (entityId, tab = 'general') => set({ entityId, tab }),
      close: () => set({ entityId: null }),
      setMode: (mode) => set({ mode }),
      setWidth: (width) => set({ width: clampWidth(width) }),
      setList: (list) => set({ list }),
    }),
    { name: 'syncrolws-detail', partialize: (s) => ({ mode: s.mode, width: s.width }) },
  ),
);

/** A view tells what it lists, in the order shown. */
export function useCurrentList(ids: readonly string[]): void {
  const key = ids.join(',');
  React.useEffect(() => {
    useDetail.getState().setList(key ? key.split(',') : []);
    return () => useDetail.getState().setList([]);
  }, [key]);
}
