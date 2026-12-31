/** Bookkeeping after a device request. It runs beside the request, unawaited. */
import { eq, sql } from 'drizzle-orm';
import { db } from './db/client';
import { devices } from './db/schema';

/**
 * `currentHash` is the hash of the request's token if it was the current one.
 * The first use of a renewed token retires the one before it. The row is
 * compared again here: `renew` may have replaced the token in the meantime, and
 * then the one before it must stay valid.
 */
export async function touchDevice(deviceId: string, currentHash: string | null): Promise<void> {
  await db
    .update(devices)
    .set({
      last_seen_at: new Date(),
      ...(currentHash
        ? {
            previous_token_hash: sql`CASE WHEN ${devices.token_hash} = ${currentHash} THEN NULL ELSE ${devices.previous_token_hash} END`,
          }
        : {}),
    })
    .where(eq(devices.id, deviceId));
}
