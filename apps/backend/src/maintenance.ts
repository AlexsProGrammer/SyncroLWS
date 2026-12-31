/** Daily cleanup: old audit entries, IP addresses, unused files, unfinished uploads. */
import { and, eq, isNotNull, lt, notLike } from 'drizzle-orm';
import { isIPv4 } from 'node:net';
import { db } from './db/client';
import { auditLog } from './db/schema';
import { env } from './config/env';
import { collectOrphanedFiles } from './files';
import { cleanUpUploads } from './uploads';

const DAY_MS = 24 * 60 * 60 * 1000;
export const IP_FULL_DAYS = 7;

/** Keep the network only: /24 for IPv4, /48 for IPv6. */
export function shortenIp(ip: string): string {
  const address = ip.replace(/^::ffff:/, '');
  if (isIPv4(address)) return `${address.split('.').slice(0, 3).join('.')}.0/24`;
  const [head = '', tail] = address.split('::');
  const groups = head ? head.split(':') : [];
  if (tail !== undefined) {
    const end = tail ? tail.split(':') : [];
    groups.push(...Array<string>(Math.max(0, 8 - groups.length - end.length)).fill('0'), ...end);
  }
  return `${groups.slice(0, 3).join(':')}::/48`;
}

export async function cleanUpAuditLog(
  retentionDays = env.AUDIT_RETENTION_DAYS,
  now = Date.now(),
): Promise<void> {
  await db.delete(auditLog).where(lt(auditLog.ts, new Date(now - retentionDays * DAY_MS)));

  // A shortened address contains '/'.
  const old = and(
    lt(auditLog.ts, new Date(now - IP_FULL_DAYS * DAY_MS)),
    isNotNull(auditLog.ip_addr),
    notLike(auditLog.ip_addr, '%/%'),
  );
  const rows = await db.selectDistinct({ ip: auditLog.ip_addr }).from(auditLog).where(old);
  for (const { ip } of rows) {
    await db
      .update(auditLog)
      .set({ ip_addr: shortenIp(ip!) })
      .where(and(old, eq(auditLog.ip_addr, ip!)));
  }
}

async function runOnce(): Promise<void> {
  for (const job of [() => cleanUpAuditLog(), () => collectOrphanedFiles(), () => cleanUpUploads()]) {
    await job().catch((err) => console.error('[maintenance] failed:', err));
  }
}

/** Runs now and once a day. Returns a function that stops it. */
export function startMaintenance(): () => void {
  void runOnce();
  const timer = setInterval(() => void runOnce(), DAY_MS);
  timer.unref();
  return () => clearInterval(timer);
}
