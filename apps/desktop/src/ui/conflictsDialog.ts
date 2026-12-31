import { create } from 'zustand';

/** The conflict view is opened from the header. */
export const useConflictsDialog = create<{ open: boolean }>(() => ({ open: false }));
