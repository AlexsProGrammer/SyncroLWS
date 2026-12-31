/** What every writer of synced rows does inside its transaction. */
import { sql } from 'drizzle-orm';
import type { db } from './db/client';

export const SYNC_CHANNEL = 'syncrolws_sync';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface WorkspaceChange {
  workspace_id: string;
  /** Devices only hear about rows of their own profile. */
  profile_id: string;
  revision: number;
}

/**
 * One writer per workspace at a time, until commit. Revisions are then committed
 * in the order they were assigned, so a pull cannot miss a row that commits late.
 * Call before the first `nextval('sync_revision')`.
 */
export async function lockWorkspace(tx: Tx, workspaceId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${workspaceId}, 0))`);
}

/** Delivered to every server process when the transaction commits. */
export async function notifyWorkspace(tx: Tx, change: WorkspaceChange): Promise<void> {
  await tx.execute(sql`SELECT pg_notify(${SYNC_CHANNEL}, ${JSON.stringify(change)})`);
}
