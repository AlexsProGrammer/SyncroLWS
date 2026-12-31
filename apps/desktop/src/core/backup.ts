/**
 * Backups. The copying, checking and restoring happens in Rust
 * (`src-tauri/src/backup.rs`); this module decides when and tells the user.
 */
import { t } from '@/i18n';
import { invoke } from '@tauri-apps/api/core';
import {
  getCurrentProfileId,
  getProfileSetting,
  setProfileSetting,
} from './db';
import { eventBus } from './events';
import { useSyncStore } from '@/store/syncStore';

// ── Backup config ────────────────────────────────────────────────────────────

export type BackupSchedule =
  | { kind: 'on_open' }
  | { kind: 'every_n_hours'; intervalHours: number }
  | { kind: 'daily_at'; hhmm: string }; // "HH:MM" 24h

export interface BackupConfig {
  enabled: boolean;
  schedule: BackupSchedule;
  /** How many timestamped snapshots to keep per profile. 0 = keep all. */
  retentionCount: number;
}

export const DEFAULT_BACKUP_CONFIG: BackupConfig = {
  enabled: true,
  schedule: { kind: 'every_n_hours', intervalHours: 6 },
  retentionCount: 14,
};

const SETTING_KEY = 'backup.config';
/** Re-evaluate scheduled backups every minute. */
const TICK_MS = 60 * 1000;

export async function getBackupConfig(): Promise<BackupConfig> {
  const raw = await getProfileSetting(SETTING_KEY);
  if (!raw) return DEFAULT_BACKUP_CONFIG;
  try {
    const parsed = JSON.parse(raw) as Partial<BackupConfig>;
    return { ...DEFAULT_BACKUP_CONFIG, ...parsed };
  } catch {
    return DEFAULT_BACKUP_CONFIG;
  }
}

export async function setBackupConfig(config: BackupConfig): Promise<void> {
  await setProfileSetting(SETTING_KEY, JSON.stringify(config));
}

// ── Backups ──────────────────────────────────────────────────────────────────

interface RunResult {
  ok: boolean;
  error?: string;
}

export interface BackupList {
  folder: string;
  total_size: number;
  /** Newest first. */
  backups: { name: string; created_at: string | null; size: number }[];
}

export interface BackupStatus {
  lastSuccessAt: string | null;
  /** Message of the last run, if it failed. */
  lastError: string | null;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** A folder name that sorts by time. */
function timestampName(date: Date): string {
  return date.toISOString().replace(/[:.]/g, '-');
}

/** Back up the active profile with all its workspaces and files. */
export async function runBackupNow(): Promise<RunResult> {
  const profileId = getCurrentProfileId();
  if (!profileId) return { ok: false, error: t('No active profile.') };

  const now = new Date();
  try {
    await setProfileSetting('backup.lastAttemptAt', now.toISOString());
    const { retentionCount } = await getBackupConfig();
    await invoke('create_backup', {
      profileId,
      name: timestampName(now),
      createdAt: now.toISOString(),
      keep: retentionCount,
    });
    await setProfileSetting('backup.lastRunAt', now.toISOString());
    await setProfileSetting('backup.lastError', '');
    eventBus.emit('notification:show', {
      title: t('Backup complete'),
      body: t('Workspaces and files are saved.'),
      type: 'info',
    });
    return { ok: true };
  } catch (err) {
    const message = errorMessage(err);
    console.error('[backup] Failed to create backup:', err);
    await setProfileSetting('backup.lastError', message).catch(() => undefined);
    eventBus.emit('notification:show', { title: t('Backup failed'), body: message, type: 'error' });
    return { ok: false, error: message };
  }
}

export async function getBackupStatus(): Promise<BackupStatus> {
  return {
    lastSuccessAt: await getProfileSetting('backup.lastRunAt'),
    lastError: (await getProfileSetting('backup.lastError')) || null,
  };
}

export async function listAvailableBackups(): Promise<BackupList> {
  const profileId = getCurrentProfileId();
  if (!profileId) return { folder: '', total_size: 0, backups: [] };
  return invoke<BackupList>('list_backups', { profileId });
}

/**
 * Why restoring is not offered, or null. A restored database is older than what
 * the server holds, and the sync engine cannot merge that safely yet.
 */
export function restoreBlockedReason(): string | null {
  const { deviceToken, userToken } = useSyncStore.getState();
  if (!deviceToken && !userToken) return null;
  return t('Restoring is not yet supported for a profile that is connected to a server.');
}

/** Check the backup, then restart the app, which restores it while starting. */
export async function restoreFromBackup(name: string): Promise<RunResult> {
  const profileId = getCurrentProfileId();
  if (!profileId) return { ok: false, error: t('No active profile.') };
  const blocked = restoreBlockedReason();
  if (blocked) return { ok: false, error: blocked };
  try {
    const now = new Date();
    await invoke('restore_backup', {
      profileId,
      name,
      safetyName: `before-restore-${timestampName(now)}`,
      createdAt: now.toISOString(),
    });
    return { ok: true };
  } catch (err) {
    const message = errorMessage(err);
    console.error('[backup] Failed to restore backup:', err);
    eventBus.emit('notification:show', { title: t('Restore failed'), body: message, type: 'error' });
    return { ok: false, error: message };
  }
}

/** Tell the user how a restore went that happened while the app started. */
export async function announceRestoreResult(): Promise<void> {
  const result = await invoke<{ ok: boolean; message: string } | null>('take_restore_result');
  if (!result) return;
  eventBus.emit('notification:show', {
    title: result.ok ? t('Restore complete') : t('Restore failed'),
    body: result.message,
    type: result.ok ? 'info' : 'error',
  });
}

// ── Scheduler ────────────────────────────────────────────────────────────────

function shouldRun(config: BackupConfig, lastRunIso: string | null, nowMs: number): boolean {
  if (!config.enabled) return false;
  switch (config.schedule.kind) {
    case 'on_open':
      // Already handled by the on-startup invocation; never re-fire on tick.
      return false;
    case 'every_n_hours': {
      const hours = Math.max(0.1, config.schedule.intervalHours);
      if (!lastRunIso) return true;
      const last = Date.parse(lastRunIso);
      if (Number.isNaN(last)) return true;
      return nowMs - last >= hours * 60 * 60 * 1000;
    }
    case 'daily_at': {
      const [hStr, mStr] = config.schedule.hhmm.split(':');
      const targetH = Number(hStr ?? '0');
      const targetM = Number(mStr ?? '0');
      if (Number.isNaN(targetH) || Number.isNaN(targetM)) return false;
      const now = new Date(nowMs);
      // Run if we're inside the 1-minute scheduling window AND haven't already run today.
      if (now.getHours() !== targetH || now.getMinutes() !== targetM) return false;
      if (!lastRunIso) return true;
      const last = new Date(lastRunIso);
      return last.toDateString() !== now.toDateString();
    }
  }
}

/**
 * Starts the periodic backup scheduler.
 *
 * Behaviour:
 *   - Reads the active profile's backup config from `profile_settings` each tick.
 *   - On startup (after first profile load), runs once if `schedule.kind === 'on_open'`.
 *   - Then ticks every minute and re-evaluates the schedule.
 *
 * Returns a cleanup function to cancel the interval.
 */
export function startBackupScheduler(): () => void {
  let firedOnOpenForProfileId: string | null = null;

  const tick = async (): Promise<void> => {
    const profileId = getCurrentProfileId();
    if (!profileId) return;

    let config: BackupConfig;
    try {
      config = await getBackupConfig();
    } catch {
      return;
    }
    if (!config.enabled) return;

    // One-time on-open run per profile load.
    if (config.schedule.kind === 'on_open' && firedOnOpenForProfileId !== profileId) {
      firedOnOpenForProfileId = profileId;
      void runBackupNow();
      return;
    }

    // The last attempt, not the last success: a failing backup must not be
    // retried (and reported) every minute.
    const lastRun =
      (await getProfileSetting('backup.lastAttemptAt')) ??
      (await getProfileSetting('backup.lastRunAt'));
    if (shouldRun(config, lastRun, Date.now())) {
      void runBackupNow();
    }
  };

  // Run an initial tick shortly after boot (gives profile time to load).
  const bootTimer = setTimeout(() => void tick(), 5_000);
  const intervalId = setInterval(() => void tick(), TICK_MS);

  return () => {
    clearTimeout(bootTimer);
    clearInterval(intervalId);
  };
}
