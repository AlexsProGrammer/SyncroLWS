import { useEffect, useState } from 'react';

/** The current time, updated every `ms` while `active`. */
export function useNow(active: boolean, ms = 1000): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [active, ms]);
  return now;
}

/** Elapsed time comes from the start, so a sleeping computer does not matter. */
export function secondsSince(start: string, now: number): number {
  return Math.max(0, Math.floor((now - new Date(start).getTime()) / 1000));
}
