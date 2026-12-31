/**
 * One-time corrections of data written by earlier bugs. Each looks for the wrong
 * state first, so running it again does nothing. A backup is made before any
 * change; without one nothing is changed.
 */
import { runBackupNow } from './backup';
import { listByAspect, listMisplacedTimeLogs, moveTimeLogs, updateAspect } from './entityStore';
import { mergeIntoWeeks } from '@/modules/habits/period';
import type { HabitAspectData } from '@syncrohws/shared-types';
import { assertCanMutate } from './permissions';
import { resolveToolInstance } from './toolInstances';
import { eventBus } from './events';

export async function runRepairs(): Promise<void> {
  try {
    assertCanMutate();
  } catch {
    return; // read-only: somebody else repairs
  }
  const logs = await listMisplacedTimeLogs();
  const habits = await weeklyHabitsWithDailyKeys();
  if (logs.length === 0 && habits.length === 0) return;
  if (!(await runBackupNow()).ok) return;
  if (logs.length > 0) await moveTimeLogs(logs, await resolveToolInstance('time-tracker'));
  for (const { aspectId, completions } of habits) {
    await updateAspect(aspectId, { data: { completions } });
  }
}

async function weeklyHabitsWithDailyKeys() {
  const found: { aspectId: string; completions: Record<string, number> }[] = [];
  for (const { aspect } of await listByAspect('habit')) {
    const data = aspect.data as Partial<HabitAspectData>;
    if (data.frequency !== 'weekly') continue;
    const completions = mergeIntoWeeks(data.completions ?? {});
    if (completions) found.push({ aspectId: aspect.id, completions });
  }
  return found;
}

let running: Promise<void> = Promise.resolve();
eventBus.on('workspace:switched', () => {
  running = running.then(runRepairs).catch((err) => console.warn('[repairs] failed:', err));
});
