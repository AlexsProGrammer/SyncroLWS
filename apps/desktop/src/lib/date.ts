/**
 * Local calendar dates. `toISOString()` gives the UTC date, which between
 * midnight and 01:00/02:00 German time is still yesterday.
 */
function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** `YYYY-MM-DD` of the local day. */
export function localDateKey(date: Date = new Date()): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function startOfLocalDay(date: Date = new Date()): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/** The local midnight of a `YYYY-MM-DD` key. */
export function parseDateKey(key: string): Date {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y!, m! - 1, d!);
}

/** `days` later at the same time of day, also across clock changes. */
export function addDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

export function addDaysToKey(key: string, days: number): string {
  return localDateKey(addDays(parseDateKey(key), days));
}

/** The date of the Monday that starts the week. */
export function weekKey(date: Date = new Date()): string {
  return localDateKey(addDays(startOfLocalDay(date), -((date.getDay() + 6) % 7)));
}
