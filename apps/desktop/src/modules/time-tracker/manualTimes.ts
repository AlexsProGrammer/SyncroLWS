import { addDays, parseDateKey } from '@/lib/date';

/** A manual entry. An end before the start is on the next day. */
export function manualTimes(date: string, startTime: string, endTime: string) {
  const at = (day: Date, time: string) => {
    const [h, m] = time.split(':').map(Number);
    return new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m);
  };
  const start = at(parseDateKey(date), startTime);
  let end = at(parseDateKey(date), endTime);
  const nextDay = end < start;
  if (nextDay) end = at(addDays(parseDateKey(date), 1), endTime);
  return { start, end, nextDay, seconds: Math.floor((end.getTime() - start.getTime()) / 1000) };
}
