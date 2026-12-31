/**
 * Connect this device to a server: address, account, profile, first download.
 *
 * "join" is for a new installation: only profiles that already exist on the
 * server can be picked. "connect" also offers to upload the open profile.
 */
import { formatDate } from '@/i18n/format';
import { t } from '@/i18n';
import * as React from 'react';
import { create } from 'zustand';
import { isProtected, useProfileStore } from '@/store/profileStore';
import { useSyncStore } from '@/store/syncStore';
import {
  listProfiles,
  pairDevice,
  setFirstPassword,
  signIn,
  testServer,
  type ServerProfile,
} from '@/core/pairing';
import { syncEngine } from '@/core/sync';
import { MIN_PASSWORD_LENGTH } from '@/core/auth';
import { Button } from './components/button';
import { Input } from './components/input';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from './components/dialog';

type Step = 'server' | 'account' | 'new-password' | 'profile' | 'download' | 'done';

interface Props {
  mode: 'join' | 'connect';
  onDone: () => void;
  onCancel: () => void;
}

function Field({
  label,
  ...input
}: { label: string } & React.ComponentProps<typeof Input>): React.ReactElement {
  return (
    <label className="flex flex-col gap-1.5 text-sm font-medium text-foreground">
      {label}
      <Input {...input} />
    </label>
  );
}

const lastUsed = (iso: string | null): string =>
  iso ? t('last used {{date}}', { date: formatDate(iso) }) : t('not used yet');

export function ConnectWizard({ mode, onDone, onCancel }: Props): React.ReactElement {
  const [step, setStep] = React.useState<Step>('server');
  const [serverUrl, setServerUrl] = React.useState(() =>
    mode === 'connect' ? useSyncStore.getState().syncUrl : '',
  );
  const [email, setEmail] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [newPassword, setNewPassword] = React.useState('');
  const [deviceName, setDeviceName] = React.useState(() =>
    `Device ${navigator.platform || ''}`.trim(),
  );
  const [profiles, setProfiles] = React.useState<ServerProfile[]>([]);
  const [error, setError] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const token = React.useRef('');

  const local = useProfileStore((s) => s.profiles);
  const activeId = useProfileStore((s) => s.activeProfileId);
  const active = mode === 'connect' ? local.find((p) => p.id === activeId) : undefined;
  const downloaded = useSyncStore((s) => s.downloaded);

  async function run(work: () => Promise<void>): Promise<void> {
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function toProfiles(): Promise<void> {
    setProfiles(await listProfiles(serverUrl, token.current));
    setStep('profile');
  }

  const checkServer = () =>
    run(async () => {
      await testServer(serverUrl);
      setStep('account');
    });

  const login = () =>
    run(async () => {
      const result = await signIn(serverUrl, email.trim(), password);
      token.current = result.token;
      if (result.mustChangePassword) setStep('new-password');
      else await toProfiles();
    });

  const changePassword = () =>
    run(async () => {
      token.current = await setFirstPassword(serverUrl, token.current, password, newPassword);
      await toProfiles();
    });

  const connect = (profile: { id: string; name: string; color?: string }) =>
    run(async () => {
      const paired = await pairDevice(serverUrl, token.current, {
        deviceName: deviceName.trim() || 'Device',
        profileId: profile.id,
        profileName: profile.name,
        profileColor: profile.color,
      });
      const store = useProfileStore.getState();
      const here = store.profiles.find((p) => p.id === profile.id);
      if (here && here.id !== store.activeProfileId && isProtected(here)) {
        throw new Error(`“${here.name}” is protected. Switch to it first, then connect.`);
      }
      await store.adoptProfile(profile);
      await useProfileStore.getState().setActiveProfile(profile.id);
      const sync = useSyncStore.getState();
      sync.setSyncUrl(serverUrl.trim().replace(/\/+$/, ''));
      sync.setPairing(paired);
      token.current = '';
      setPassword('');
      setStep('download');
      await syncEngine.syncNow();
      const failed = useSyncStore.getState().lastError;
      if (failed) setError(t('Connected, but the first sync failed: {{failed}}. It is retried.', { failed }));
      setStep('done');
    });

  return (
    <div className="flex w-full max-w-sm flex-col gap-4">
      <h3 className="text-base font-semibold text-foreground">
        {mode === 'join' ? t('Use my existing data') : t('Connect this device')}
      </h3>

      {step === 'server' && (
        <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void checkServer(); }}>
          <Field label={t('Server address')} type="url" autoFocus value={serverUrl}
            placeholder="https://sync.example.com" onChange={(e) => setServerUrl(e.target.value)} />
          <Button type="submit" disabled={busy || !serverUrl.trim()}>
            {busy ? t('Testing…') : t('Test connection')}
          </Button>
        </form>
      )}

      {step === 'account' && (
        <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void login(); }}>
          <Field label={t('Email')} type="email" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />
          <Field label={t('Password')} type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
          <Field label={t('Name of this device')} value={deviceName} onChange={(e) => setDeviceName(e.target.value)} />
          <Button type="submit" disabled={busy || !email || !password}>
            {busy ? t('Signing in…') : t('Sign in')}
          </Button>
        </form>
      )}

      {step === 'new-password' && (
        <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void changePassword(); }}>
          <p className="text-sm text-muted-foreground">{t('This is your first sign-in. Choose your own password.')}</p>
          <Field label={t('New password (at least {{MIN_PASSWORD_LENGTH}} characters)', { MIN_PASSWORD_LENGTH })} type="password" autoFocus
            value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
          <Button type="submit" disabled={busy || newPassword.length < MIN_PASSWORD_LENGTH}>{t('Save')}</Button>
        </form>
      )}

      {step === 'profile' && (
        <div className="flex flex-col gap-3">
          {profiles.length > 0 && (
            <>
              <p className="text-sm font-medium text-foreground">{t('Use existing profile')}</p>
              {profiles.map((p) => (
                <Button key={p.id} variant="outline" disabled={busy} className="h-auto justify-between py-2"
                  onClick={() => void connect(p)}>
                  <span className="flex items-center gap-2">
                    <span className="h-3 w-3 rounded-full" style={{ backgroundColor: p.color }} />
                    {p.name}
                  </span>
                  <span className="text-xs text-muted-foreground">{lastUsed(p.last_used_at)}</span>
                </Button>
              ))}
              {active && !profiles.some((p) => p.id === active.id) && (
                <p className="text-xs text-muted-foreground">
                  {t('Picking one of these does not merge it with “{{name}}”, which stays on this device. To bring a workspace across: switch back to “{{name}}”, open the menu next to the workspace and choose “Copy to profile”.', { name: active.name })}
                </p>
              )}
            </>
          )}
          {active && !profiles.some((p) => p.id === active.id) && (
            <Button disabled={busy} onClick={() => void connect(active)}>
              {t('Upload “{{name}}” as new profile', { name: active.name })}
            </Button>
          )}
          {!active && profiles.length === 0 && (
            <p className="text-sm text-muted-foreground">
              {t('This account has no profile yet. Connect your first device from its settings, under Sync.')}
            </p>
          )}
        </div>
      )}

      {step === 'download' && (
        <p className="animate-pulse text-sm text-muted-foreground">
          {t('Downloading your data…')}{downloaded !== null ? t(' {{downloaded}} entries so far', { downloaded }) : ''}
        </p>
      )}

      {step === 'done' && (
        <>
          <p className="text-sm text-foreground">{t('This device is connected.')}</p>
          <Button onClick={onDone}>{t('Done')}</Button>
        </>
      )}

      {error && <p className="text-xs text-destructive">{error}</p>}
      {step !== 'download' && step !== 'done' && (
        <Button variant="ghost" size="sm" onClick={onCancel} disabled={busy}>{t('Cancel')}</Button>
      )}
    </div>
  );
}

export const useConnectDialog = create<{ open: boolean }>(() => ({ open: false }));

/** Mounted next to the views: connecting can switch the profile, which would
 *  remove anything inside the settings. */
export function ConnectDialog(): React.ReactElement {
  const open = useConnectDialog((s) => s.open);
  const close = (): void => useConnectDialog.setState({ open: false });
  return (
    <Dialog open={open} onOpenChange={(v) => !v && close()}>
      <DialogContent className="max-h-[85vh] max-w-md overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="sr-only">{t('Connect this device')}</DialogTitle>
        </DialogHeader>
        <ConnectWizard mode="connect" onDone={close} onCancel={close} />
      </DialogContent>
    </Dialog>
  );
}
