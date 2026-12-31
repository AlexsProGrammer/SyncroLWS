/**
 * One-time corrections of data written by earlier bugs. Each looks for the wrong
 * state first, so running it again does nothing. A backup is made before any
 * change; without one nothing is changed.
 */
import { runBackupNow } from './backup';
import { listMisplacedTimeLogs, moveTimeLogs } from './entityStore';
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
  if (logs.length === 0) return;
  if (!(await runBackupNow()).ok) return;
  await moveTimeLogs(logs, await resolveToolInstance('time-tracker'));
}

let running: Promise<void> = Promise.resolve();
eventBus.on('workspace:switched', () => {
  running = running.then(runRepairs).catch((err) => console.warn('[repairs] failed:', err));
});
