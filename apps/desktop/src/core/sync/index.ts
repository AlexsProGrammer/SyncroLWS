/**
 * Sync between the local workspace databases and the server. See `engine.ts`.
 *
 * Nothing in this folder may call `getWorkspaceDB()`: it returns whatever
 * workspace is open at that moment. Every function gets the database it works
 * on as an argument (checked by `boundaries.test.ts`).
 */
export { syncEngine } from './engine';
export { listConflicts, resolveConflict, type Choice, type Conflict } from './conflicts';
