/**
 * Reminders of all tools for all workspaces of the profile. They only work while
 * the app runs. What was shown is remembered on this device.
 */
import { getReminders, type Reminder } from '@/registry/capabilities';
import { getProfileSetting, openWorkspaceDB, setProfileSetting } from './db';
import { notify } from './notify';

/** A reminder missed by more than this (app closed, device asleep) is not shown. */
export const LATE_MS = 15 * 60_000;
const EVERY_MS = 30_000;
const SENT_KEY = 'reminders_sent';
const KEEP_MS = 3 * 86_400_000;

export function dueReminders(all: Reminder[], sent: Record<string, number>, now: number): Reminder[] {
  return all.filter((r) => r.at <= now && r.at > now - LATE_MS && !(r.key in sent));
}

export async function checkReminders(workspaceIds: string[], now = Date.now()): Promise<number> {
  const sent = JSON.parse((await getProfileSetting(SENT_KEY)) || '{}') as Record<string, number>;
  let count = 0;
  for (const id of workspaceIds) {
    const found = await getReminders(new Date(now - LATE_MS), new Date(now), await openWorkspaceDB(id));
    for (const reminder of dueReminders(found, sent, now)) {
      sent[reminder.key] = reminder.at;
      count++;
      await notify(reminder.title, reminder.body);
    }
  }
  if (count) {
    for (const [key, at] of Object.entries(sent)) if (at < now - KEEP_MS) delete sent[key];
    await setProfileSetting(SENT_KEY, JSON.stringify(sent));
  }
  return count;
}

export function startReminders(workspaceIds: () => string[], enabled: () => boolean): () => void {
  let running = false;
  const tick = (): void => {
    if (running || !enabled()) return;
    running = true;
    void checkReminders(workspaceIds())
      .catch((err) => console.warn('[reminders]', err))
      .finally(() => (running = false));
  };
  const timer = setInterval(tick, EVERY_MS);
  tick();
  return () => clearInterval(timer);
}
