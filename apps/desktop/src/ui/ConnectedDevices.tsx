/** The devices that sync this profile. */
import { formatDateTime } from '@/i18n/format';
import { confirmAction } from './components/ConfirmDialog';
import { t } from '@/i18n';
import * as React from 'react';
import { useSyncStore } from '@/store/syncStore';
import { disconnectDevice, listDevices, type DeviceRow } from '@/core/pairing';
import { Button } from './components/button';

export function ConnectedDevices(): React.ReactElement | null {
  const serverUrl = useSyncStore((s) => s.syncUrl);
  const token = useSyncStore((s) => s.deviceToken);
  const ownId = useSyncStore((s) => s.deviceId);
  const [devices, setDevices] = React.useState<DeviceRow[]>([]);
  const [error, setError] = React.useState('');

  const load = React.useCallback(async () => {
    if (!serverUrl || !token) return;
    try {
      setDevices((await listDevices(serverUrl, token)).filter((d) => !d.revoked_at));
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [serverUrl, token]);

  React.useEffect(() => {
    void load();
  }, [load]);

  async function disconnect(device: DeviceRow): Promise<void> {
    if (!(await confirmAction({
      title: t('Disconnect “{{name}}”?', { name: device.name }),
      description: t('It keeps its data but stops syncing.'),
      confirm: t('Disconnect'),
      destructive: true,
    }))) return;
    try {
      await disconnectDevice(serverUrl, token, device.id);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  if (!token) return null;
  return (
    <div className="space-y-2 rounded-lg border border-border p-3">
      <p className="text-sm font-medium text-foreground">{t('Connected devices')}</p>
      {devices.map((d) => (
        <div key={d.id} className="flex items-center justify-between text-sm">
          <span>
            {d.name}
            {d.id === ownId && <span className="ml-1 text-xs text-primary">{t('(this device)')}</span>}
            <span className="block text-xs text-muted-foreground">
              {d.last_seen_at ? t('Last sync {{value}}', { value: formatDateTime(d.last_seen_at) }) : t('Never synced')}
            </span>
          </span>
          {d.id !== ownId && (
            <Button variant="ghost" size="sm" onClick={() => void disconnect(d)}>{t('Disconnect')}</Button>
          )}
        </div>
      ))}
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}
