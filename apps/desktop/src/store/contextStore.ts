/** What “New” fills in: the project whose page is open. */
import { create } from 'zustand';

export const useContextStore = create<{ projectId: string | null }>(() => ({ projectId: null }));
