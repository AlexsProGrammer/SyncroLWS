/**
 * Sync engine: decides when which workspace is synced.
 *
 * One cycle pulls and then pushes one workspace. Cycles never overlap. The open
 * workspace goes first, the others follow one after another. Cycles are started
 * by local changes, by notices from the server (`live.ts`) and by polling.
 */
import { t } from '@/i18n';
import type { SyncNotification } from '@syncrohws/shared-types';
import { getCurrentWorkspaceId, getDB, openWorkspaceDB, type WorkspaceHandle } from '../db';
import { eventBus } from '../events';
import { SYNC } from '../config';
import { useSyncStore } from '../../store/syncStore';
import { useProfileStore } from '../../store/profileStore';
import { countConflicts } from './conflicts';
import { cursorStatement, readCursor, writeMeta, type SyncContext } from './context';
import { AuthRejectedError, trpcMutation } from './http';
import { startLive } from './live';
import { pull } from './pull';
import { push, RESTORE_KEY } from './push';
import { syncWorkspaceList } from './workspaceList';

/** Polling while the server does not push notices. */
const FOREGROUND_INTERVAL_MS = 15_000;
const BACKGROUND_INTERVAL_MS = 60_000;
/** How often polling also covers the workspaces that are not open. */
const ALL_WORKSPACES_MS = 60_000;

/** Enterprise profiles use the user JWT; personal profiles the device JWT. */
function activeBearerToken(): string {
  const profiles = useProfileStore.getState();
  const profile = profiles.profiles.find((p) => p.id === profiles.activeProfileId);
  const sync = useSyncStore.getState();
  return profile?.mode === 'enterprise' ? sync.userToken : sync.deviceToken;
}

/** Server and token, or null while syncing is not possible. */
function credentials(): { serverUrl: string; token: string } | null {
  const state = useSyncStore.getState();
  const token = activeBearerToken();
  if (!state.isSyncActive || !token || !state.syncUrl) return null;
  if (state.mustChangePassword || state.readonly) return null;
  return { serverUrl: state.syncUrl, token };
}

function isEnterprise(): boolean {
  const profiles = useProfileStore.getState();
  return profiles.profiles.find((p) => p.id === profiles.activeProfileId)?.mode === 'enterprise';
}

/** The role in a shared workspace; undefined for a workspace that is not shared. */
async function sharedRole(workspaceId: string): Promise<string | undefined> {
  if (!isEnterprise()) return undefined;
  const [row] = await getDB().select<{ role: string }[]>(
    `SELECT role FROM workspace_membership_cache WHERE workspace_id = ?`,
    [workspaceId],
  );
  return row?.role;
}

/**
 * All workspaces of the profile that have a database. A team member only syncs
 * what is shared with them; the server refuses the rest.
 */
async function workspaceIds(): Promise<string[]> {
  try {
    const rows = await getDB().select<{ id: string }[]>(
      `SELECT id FROM workspaces WHERE deleted_at IS NULL AND icon <> 'folder-group'
        ORDER BY sort_order`,
    );
    const member = isEnterprise() && useSyncStore.getState().orgRole === 'member';
    const out: string[] = [];
    for (const { id } of rows) {
      const role = await sharedRole(id);
      if (role === 'removed' || (member && !role)) continue;
      out.push(id);
    }
    return out;
  } catch {
    return [];
  }
}

// ── device token renewal ─────────────────────────────────────────────────────

/** Device tokens live 90 days; replace them well before that. */
const RENEW_AFTER_SECONDS = 30 * 24 * 60 * 60;

function tokenAgeSeconds(token: string): number {
  try {
    const payload = token.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/');
    const { iat } = JSON.parse(atob(payload)) as { iat?: number };
    return iat ? Date.now() / 1000 - iat : 0;
  } catch {
    return 0;
  }
}

/** Returns the token to use for this cycle. Never throws: the old one still works. */
async function renewDeviceToken(serverUrl: string, token: string): Promise<string> {
  const store = useSyncStore.getState();
  if (token !== store.deviceToken || tokenAgeSeconds(token) < RENEW_AFTER_SECONDS) return token;
  try {
    const renewed = await trpcMutation<{ token: string }>(
      serverUrl,
      token,
      'auth.devices.renew',
      {},
    );
    store.setPairing({
      token: renewed.token,
      deviceId: store.deviceId,
      deviceName: store.deviceName,
      profileId: store.profileId,
    });
    return renewed.token;
  } catch (err) {
    // For example a server older than this app.
    console.warn('[sync] could not renew the device token:', err);
    return token;
  }
}

// ── status of the open workspace ─────────────────────────────────────────────

async function status(ws: WorkspaceHandle) {
  const [pending] = await ws.db.select<{ n: number }[]>(
    `SELECT
       (SELECT COUNT(*) FROM base_entities WHERE dirty = 1) +
       (SELECT COUNT(*) FROM entity_aspects WHERE dirty = 1) +
       (SELECT COUNT(*) FROM entity_relations WHERE dirty = 1) +
       (SELECT COUNT(*) FROM workspace_tools WHERE dirty = 1) +
       (SELECT COUNT(*) FROM sync_tombstones WHERE dirty = 1) AS n`,
  );
  const refused = await ws.db.select<{ title: string; reason: string }[]>(
    `SELECT COALESCE(NULLIF(e.title, ''), t.name, 'Untitled') AS title, r.reason
       FROM sync_rejected r
       LEFT JOIN workspace_tools t ON t.id = r.id
       LEFT JOIN entity_aspects a ON a.id = r.id
       LEFT JOIN base_entities e ON e.id = IFNULL(a.entity_id, r.id)`,
  );
  return {
    pendingChanges: pending?.n ?? 0,
    conflictCount: await countConflicts(ws),
    refused,
  };
}

async function refreshStatus(): Promise<void> {
  const id = getCurrentWorkspaceId();
  if (!id) return;
  try {
    const next = await status(await openWorkspaceDB(id));
    if (id === getCurrentWorkspaceId()) useSyncStore.getState().setStatus(next);
  } catch {
    // The profile is being switched.
  }
}

// ── one cycle ────────────────────────────────────────────────────────────────

/** Doubles the delay after failed pushes, so a struggling server gets a rest. */
let backoffMs = 0;

async function syncWorkspace(workspaceId: string, signal: AbortSignal): Promise<void> {
  const target = credentials();
  if (!target || !useSyncStore.getState().online) return;
  const token = await renewDeviceToken(target.serverUrl, target.token);
  const isOpen = (): boolean => getCurrentWorkspaceId() === workspaceId;
  const ws = await openWorkspaceDB(workspaceId);
  const role = await sharedRole(workspaceId);
  const ctx: SyncContext = {
    ...ws,
    serverUrl: target.serverUrl,
    token,
    signal,
    isOpen,
    downloadOnly: role === 'viewer',
  };
  signal.throwIfAborted();

  try {
    await pull(ctx);
    const upload = () =>
      ctx.downloadOnly ? Promise.resolve({ pushed: 0, needsPull: false }) : push(ctx);
    let result = await upload();
    // A change arrived between pull and push: fetch it to show the conflict.
    if (result.needsPull) {
      await pull(ctx);
      result = await upload();
    }
    backoffMs = 0;
    await ctx.batch([cursorStatement(ctx.serverUrl, { last_error: null })]);
    if (isOpen()) {
      const now = new Date().toISOString();
      useSyncStore.getState().setStatus({
        lastPulledAt: now,
        ...(result.pushed > 0 ? { lastPushedAt: now } : {}),
        lastError: null,
      });
      await refreshStatus();
      eventBus.emit('sync:complete', { synced_at: now });
    }
  } catch (err) {
    if (signal.aborted) return;
    if (err instanceof AuthRejectedError) throw err;
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[sync] cycle of workspace ${workspaceId} failed:`, message);
    backoffMs = Math.min(Math.max(backoffMs * 2, SYNC.dirtyDebounceMs * 2), 60_000);
    await ctx.batch([cursorStatement(ctx.serverUrl, { last_error: message })]);
    if (role && /not a member|viewer role|was deleted/i.test(message)) {
      eventBus.emit('sharing:access-lost', { workspaceId });
    }
    // Workspaces in the background only log: the status shows the open one.
    if (isOpen()) {
      useSyncStore.getState().setStatus({ lastError: message });
      eventBus.emit('sync:error', { message });
    }
  }
}

// ── queue ────────────────────────────────────────────────────────────────────

const queue = new Set<string>();
let running: Promise<void> | null = null;
let current: AbortController | null = null;
let lastFullRun = 0;

function drain(): Promise<void> {
  running ??= (async () => {
    // `finally` must not run before `running` is assigned.
    await Promise.resolve();
    useSyncStore.getState().setStatus({ inFlight: true });
    eventBus.emit('sync:start', undefined);
    try {
      while (queue.size > 0 && credentials() && useSyncStore.getState().online) {
        const open = getCurrentWorkspaceId();
        const id = open && queue.has(open) ? open : queue.values().next().value!;
        queue.delete(id);
        current = new AbortController();
        try {
          await syncWorkspace(id, current.signal);
        } catch (err) {
          if (current.signal.aborted) continue;
          if (err instanceof AuthRejectedError) {
            console.warn('[sync] auth rejected; entering read-only mode');
            useSyncStore.getState().setStatus({
              lastError: 'Authentication expired — sign in again to resume sync.',
            });
            useSyncStore.getState().setReadonly(true);
            eventBus.emit('auth:expired', { reason: 'rejected' });
            queue.clear();
          } else {
            console.error('[sync] could not sync workspace', id, err);
          }
        }
      }
    } finally {
      // Whatever is left cannot run now; the next trigger queues it again.
      queue.clear();
      current = null;
      running = null;
      useSyncStore.getState().setStatus({ inFlight: false, downloaded: null });
    }
  })();
  return running;
}

function syncOpen(): Promise<void> {
  const open = getCurrentWorkspaceId();
  if (open) queue.add(open);
  return drain();
}

async function syncAll(): Promise<void> {
  lastFullRun = Date.now();
  const target = credentials();
  if (target && !isEnterprise() && useSyncStore.getState().online) {
    try {
      await syncWorkspaceList(target);
    } catch (err) {
      // For example a server older than this app. The workspaces still sync.
      console.warn('[sync] workspace list:', err);
    }
  }
  const ids = await workspaceIds();
  const open = getCurrentWorkspaceId();
  for (const id of open ? [open, ...ids] : ids) queue.add(id);
  await drain();
}

/** Cancel the running cycle: what it works on is no longer current. */
function cancel(): void {
  current?.abort();
}

async function onNotice(notice: SyncNotification): Promise<void> {
  const target = credentials();
  if (!target) return;
  const open = getCurrentWorkspaceId();
  if (notice.workspace_id !== open && !(await workspaceIds()).includes(notice.workspace_id)) return;
  // Our own pushes come back as notices too.
  const ws = await openWorkspaceDB(notice.workspace_id);
  if (notice.revision <= (await readCursor(ws, target.serverUrl))) return;
  queue.add(notice.workspace_id);
  await drain();
}

// ── lifecycle ────────────────────────────────────────────────────────────────

let stoppers: (() => void)[] = [];

export const syncEngine = {
  start(): void {
    if (stoppers.length > 0) return;
    const setStatus = useSyncStore.getState().setStatus;
    if (typeof navigator !== 'undefined') setStatus({ online: navigator.onLine ?? true });
    if (typeof document !== 'undefined') {
      setStatus({ windowVisible: document.visibilityState !== 'hidden' });
    }

    const on = <E extends Parameters<typeof eventBus.emit>[0]>(event: E, handler: () => void) => {
      eventBus.on(event, handler);
      stoppers.push(() => eventBus.off(event, handler));
    };

    // ── Local changes ──────────────────────────────────────────────────────
    let dirtyTimer: ReturnType<typeof setTimeout> | null = null;
    on('sync:dirty', () => {
      if (dirtyTimer) clearTimeout(dirtyTimer);
      dirtyTimer = setTimeout(() => void syncOpen(), Math.max(SYNC.dirtyDebounceMs, backoffMs));
      void refreshStatus();
    });
    stoppers.push(() => dirtyTimer && clearTimeout(dirtyTimer));

    let listTimer: ReturnType<typeof setTimeout> | null = null;
    const listChanged = (): void => {
      if (listTimer) clearTimeout(listTimer);
      listTimer = setTimeout(() => void syncAll(), SYNC.dirtyDebounceMs);
    };
    on('workspace:created', listChanged);
    on('workspace:updated', listChanged);
    on('workspace:deleted', listChanged);
    stoppers.push(() => listTimer && clearTimeout(listTimer));

    // ── Switches and sign-out ──────────────────────────────────────────────
    on('workspace:switched', () => {
      cancel();
      useSyncStore.getState().setStatus({ conflictCount: 0, refused: [], lastError: null });
      void refreshStatus();
      void syncOpen();
    });
    let stopLive: (() => void) | null = null;
    const restartLive = (): void => {
      stopLive?.();
      stopLive = credentials()
        ? startLive({
            credentials,
            onStatus: (live) => useSyncStore.getState().setStatus({ live }),
            onChange: (notice) =>
              void onNotice(notice).catch((err) => console.warn('[sync] notice:', err)),
          })
        : null;
    };
    on('profile:switched', () => {
      cancel();
      queue.clear();
      restartLive();
      void syncAll();
    });
    on('profile:locked', () => {
      cancel();
      queue.clear();
      stopLive?.();
      stopLive = null;
    });
    on('auth:signed-out', () => {
      cancel();
      queue.clear();
      restartLive();
    });
    // Pairing, sign-in, another server. A renewed token needs no restart.
    const connectionKey = (): string => {
      const target = credentials();
      return target ? `${target.serverUrl} ${useSyncStore.getState().userId}` : '';
    };
    let connectedTo = connectionKey();
    stoppers.push(
      useSyncStore.subscribe(() => {
        const next = connectionKey();
        if (next === connectedTo) return;
        connectedTo = next;
        cancel();
        restartLive();
        if (next) void syncAll();
      }),
    );
    restartLive();
    stoppers.push(() => stopLive?.());

    // ── Polling, the fallback ──────────────────────────────────────────────
    let timer: ReturnType<typeof setInterval> | null = null;
    const schedule = (): void => {
      if (timer) clearInterval(timer);
      const state = useSyncStore.getState();
      const interval =
        state.windowVisible && !state.live ? FOREGROUND_INTERVAL_MS : BACKGROUND_INTERVAL_MS;
      timer = setInterval(() => {
        void (Date.now() - lastFullRun >= ALL_WORKSPACES_MS ? syncAll() : syncOpen());
        schedule();
      }, interval);
    };
    schedule();
    stoppers.push(() => timer && clearInterval(timer));

    // ── Network and visibility ─────────────────────────────────────────────
    if (typeof window !== 'undefined') {
      const online = (): void => {
        useSyncStore.getState().setStatus({ online: true, lastError: null });
        restartLive();
        void syncAll();
      };
      const offline = (): void => {
        cancel();
        useSyncStore.getState().setStatus({ online: false, lastError: 'offline' });
      };
      window.addEventListener('online', online);
      window.addEventListener('offline', offline);
      stoppers.push(() => {
        window.removeEventListener('online', online);
        window.removeEventListener('offline', offline);
      });
    }
    if (typeof document !== 'undefined') {
      const visibility = (): void => {
        const visible = document.visibilityState !== 'hidden';
        useSyncStore.getState().setStatus({ windowVisible: visible });
        if (visible) void syncOpen();
        schedule();
      };
      document.addEventListener('visibilitychange', visibility);
      stoppers.push(() => document.removeEventListener('visibilitychange', visibility));
    }

    void syncAll();
  },

  stop(): void {
    for (const stop of stoppers) stop();
    stoppers = [];
    cancel();
    queue.clear();
  },

  /** "Sync now": every workspace. Resolves when all cycles are done. */
  async syncNow(): Promise<void> {
    await syncAll();
  },

  /**
   * Repair for a server that lost rows: mark every row of the open workspace
   * for upload, then sync. Newer versions on the server are downloaded first;
   * where they differ from the local ones, the user is asked.
   */
  async uploadEverythingAgain(): Promise<void> {
    const id = getCurrentWorkspaceId();
    if (!id) return;
    await syncOpen();
    const ws = await openWorkspaceDB(id);
    await ws.batch([
      ...['base_entities', 'entity_aspects', 'entity_relations', 'workspace_tools'].map((table) => ({
        sql: `UPDATE ${table} SET dirty = 1, edit_seq = edit_seq + 1`,
      })),
      { sql: `DELETE FROM sync_rejected` },
      writeMeta(RESTORE_KEY, '1'),
    ]);
    await refreshStatus();
    await syncOpen();
  },

  /** Sync one workspace now; throws if that did not work. */
  async syncWorkspaceNow(workspaceId: string): Promise<void> {
    if (!credentials() || !useSyncStore.getState().online) {
      throw new Error(t('The server is not reachable.'));
    }
    queue.add(workspaceId);
    await drain();
    const ws = await openWorkspaceDB(workspaceId);
    const [state] = await ws.db.select<{ last_error: string | null }[]>(
      `SELECT last_error FROM sync_state WHERE server_url = ?`,
      [credentials()?.serverUrl],
    );
    if (!state) throw new Error(t('The upload did not finish.'));
    if (state.last_error) throw new Error(state.last_error);
  },

  /** Pending changes and conflicts for the Settings UI. */
  refreshPending: refreshStatus,
};
