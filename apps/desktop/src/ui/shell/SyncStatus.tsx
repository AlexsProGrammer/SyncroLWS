/** Synced, syncing, offline, conflicts, signed out or local only. */
import * as React from 'react';
import { AlertTriangle, Check, CloudOff, HardDrive, LogIn, RefreshCw, XCircle } from 'lucide-react';
import { useSyncStore } from '@/store/syncStore';
import { useProfileStore } from '@/store/profileStore';
import { syncState, type SyncKind } from '@/core/syncState';
import { syncEngine } from '@/core/sync';
import { run } from '@/core/feedback';
import { useNav } from '@/store/navStore';
import { useConnectDialog } from '@/ui/ConnectWizard';
import { useConflictsDialog } from '@/ui/conflictsDialog';
import { formatDateTime } from '@/i18n/format';
import { t } from '@/i18n';
import { Button } from '@/ui/components/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/ui/components/popover';

const ICONS: Record<SyncKind, typeof Check> = {
  synced: Check,
  working: RefreshCw,
  offline: CloudOff,
  conflicts: AlertTriangle,
  signin: LogIn,
  local: HardDrive,
  error: XCircle,
};

export function SyncStatus(): React.ReactElement {
  const sync = useSyncStore();
  const profile = useProfileStore((s) => s.profiles.find((p) => p.id === s.activeProfileId));
  const enterprise = profile?.mode === 'enterprise';
  const kind = syncState({
    paired: sync.isSyncActive && !!sync.syncUrl && !!(sync.deviceToken || sync.userToken),
    signedOut: enterprise && (!sync.userToken || sync.readonly),
    online: sync.online,
    inFlight: sync.inFlight,
    pending: sync.pendingChanges,
    conflicts: sync.conflictCount,
    error: sync.lastError,
  });
  const Icon = ICONS[kind];
  const label: Record<SyncKind, string> = {
    synced: t('Synced'),
    working: sync.downloaded !== null
      ? t('Syncing… {{count}} received', { count: sync.downloaded })
      : sync.pendingChanges > 0
        ? t('Syncing… {{count}} to send', { count: sync.pendingChanges })
        : t('Syncing…'),
    offline: t('Offline, {{count}} changes waiting', { count: sync.pendingChanges }),
    conflicts: t('{{count}} conflicts', { count: sync.conflictCount }),
    signin: t('Sign in again'),
    local: t('Only on this device'),
    error: t('Sync problem'),
  };

  const syncNow = (): void =>
    void run(() => syncEngine.syncNow(), { error: t("Sync didn't work. Please try again.") });

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className={`h-8 gap-1 ${kind === 'conflicts' || kind === 'signin' || kind === 'error' ? 'text-amber-700 dark:text-amber-400' : ''}`}
          aria-label={label[kind]}
          title={label[kind]}
          onClick={(e) => {
            if (kind === 'conflicts') {
              e.preventDefault();
              useConflictsDialog.setState({ open: true });
            } else if (kind === 'signin') {
              e.preventDefault();
              if (profile) void useProfileStore.getState().lockToProfile(profile.id);
            }
          }}
        >
          <Icon className={`h-4 w-4 ${kind === 'working' ? 'motion-safe:animate-spin' : ''}`} aria-hidden />
          <span className="hidden min-[1100px]:inline">{label[kind]}</span>
        </Button>
      </PopoverTrigger>
      {kind !== 'conflicts' && kind !== 'signin' && (
        <PopoverContent align="end" className="space-y-2 text-sm">
          <p className="font-medium">{label[kind]}</p>
          {kind === 'local' && (
            <>
              <p className="text-muted-foreground">{t('Your entries are stored on this device only.')}</p>
              <Button size="sm" onClick={() => useConnectDialog.setState({ open: true })}>
                {t('Connect a device')}
              </Button>
            </>
          )}
          {kind === 'offline' && (
            <p className="text-muted-foreground">
              {t('The server can’t be reached. Your changes are kept and sent as soon as it is back.')}
            </p>
          )}
          {kind === 'error' && <p className="break-words text-muted-foreground">{sync.lastError}</p>}
          {sync.refused.length > 0 && (
            <p className="text-amber-700 dark:text-amber-400">
              {t('The server refused {{count}} entries.', { count: sync.refused.length })}{' '}
              <button type="button" className="underline" onClick={() => useNav.getState().go('settings')}>
                {t('Settings')}
              </button>
            </p>
          )}
          {kind !== 'local' && (
            <>
              <p className="text-xs text-muted-foreground">
                {t('Last sync: {{time}}', {
                  time: sync.lastPulledAt ? formatDateTime(sync.lastPulledAt) : t('never'),
                })}
              </p>
              <Button size="sm" variant="outline" disabled={sync.inFlight} onClick={syncNow}>
                {t('Sync now')}
              </Button>
            </>
          )}
        </PopoverContent>
      )}
    </Popover>
  );
}
