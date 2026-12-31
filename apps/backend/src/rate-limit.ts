/**
 * Fixed-window limit for password attempts, kept in memory: it resets on a
 * restart and is per process, which matches the single-container setup.
 * Nothing is locked permanently, so strangers cannot lock someone out for good.
 */
import { TRPCError } from '@trpc/server';

export const LOGIN_LIMIT = 10;
export const LOGIN_WINDOW_MS = 15 * 60 * 1000;

const windows = new Map<string, { count: number; resetAt: number }>();

function current(key: string, now: number) {
  let entry = windows.get(key);
  if (!entry || entry.resetAt <= now) {
    entry = { count: 0, resetAt: now + LOGIN_WINDOW_MS };
    windows.set(key, entry);
  }
  return entry;
}

/** Count a login attempt per IP and per email; throw 429 past the limit. */
export function countLoginAttempt(ip: string | undefined, email: string): void {
  const now = Date.now();
  if (windows.size > 10_000) {
    for (const [key, entry] of windows) if (entry.resetAt <= now) windows.delete(key);
  }
  const entries = [current(`ip:${ip ?? 'unknown'}`, now), current(`email:${email.toLowerCase()}`, now)];
  const blocked = entries.filter((e) => e.count >= LOGIN_LIMIT);
  if (blocked.length > 0) {
    const minutes = Math.ceil((Math.max(...blocked.map((e) => e.resetAt)) - now) / 60_000);
    throw new TRPCError({
      code: 'TOO_MANY_REQUESTS',
      message: `Too many attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`,
    });
  }
  for (const entry of entries) entry.count += 1;
}

/** A successful login clears the email count, not the IP count. */
export function clearLoginAttempts(email: string): void {
  windows.delete(`email:${email.toLowerCase()}`);
}

/** For tests. */
export function resetLoginLimits(): void {
  windows.clear();
}
