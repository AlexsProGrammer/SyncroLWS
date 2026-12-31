/**
 * Connecting a device in personal mode: sign in once, pick or create a profile
 * on the server, and get a device token for it. The password is not stored.
 */
import { t } from '@/i18n';
import { MIN_PASSWORD_LENGTH } from './auth';
import { getServerUrlError } from './serverUrl';
import { trimSlash, trpcMutation, trpcQuery } from './sync/http';

export interface ServerProfile {
  id: string;
  name: string;
  color: string;
  created_at: string;
  last_used_at: string | null;
}

export interface DeviceRow {
  id: string;
  name: string;
  profile_id: string;
  last_seen_at: string | null;
  created_at: string;
  revoked_at: string | null;
}

export async function testServer(serverUrl: string): Promise<void> {
  const urlError = getServerUrlError(serverUrl);
  if (urlError) throw new Error(urlError);
  let ok = false;
  try {
    const res = await fetch(`${trimSlash(serverUrl)}/trpc/health`, {
      signal: AbortSignal.timeout(8_000),
    });
    const body = (await res.json()) as { result?: { data?: { status?: string } } };
    ok = body.result?.data?.status === 'ok';
  } catch {
    throw new Error(t('No answer from this address. Check it and your network.'));
  }
  if (!ok) throw new Error(t('This address does not belong to a SyncroLWS server.'));
}

async function post<T>(serverUrl: string, procedure: string, input: unknown): Promise<T> {
  const res = await fetch(`${trimSlash(serverUrl)}/trpc/${procedure}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(15_000),
  });
  const body = (await res.json()) as { result?: { data: T }; error?: { message?: string } };
  if (!res.ok || !body.result) throw new Error(body.error?.message ?? `HTTP ${res.status}`);
  return body.result.data;
}

export async function signIn(
  serverUrl: string,
  email: string,
  password: string,
): Promise<{ token: string; mustChangePassword: boolean }> {
  const data = await post<{ token: string; must_change_password: boolean }>(
    serverUrl,
    'auth.login',
    { email, password },
  );
  return { token: data.token, mustChangePassword: data.must_change_password };
}

/** The first sign-in of a new account. Returns the token to go on with. */
export async function setFirstPassword(
  serverUrl: string,
  token: string,
  currentPassword: string,
  newPassword: string,
): Promise<string> {
  if (newPassword.length < MIN_PASSWORD_LENGTH) {
    throw new Error(t('New password must be at least {{MIN_PASSWORD_LENGTH}} characters.', { MIN_PASSWORD_LENGTH }));
  }
  const data = await trpcMutation<{ token: string }>(serverUrl, token, 'auth.changePassword', {
    currentPassword,
    newPassword,
    signOutOtherDevices: false,
  });
  return data.token;
}

export const listProfiles = (serverUrl: string, token: string) =>
  trpcQuery<ServerProfile[]>(serverUrl, token, 'auth.profiles.list', {});

export async function pairDevice(
  serverUrl: string,
  token: string,
  input: { deviceName: string; profileId: string; profileName: string; profileColor?: string },
): Promise<{ token: string; deviceId: string; deviceName: string; profileId: string }> {
  const data = await trpcMutation<{
    token: string;
    device: { id: string; name: string; profile_id: string };
  }>(serverUrl, token, 'auth.devices.pair', input);
  return {
    token: data.token,
    deviceId: data.device.id,
    deviceName: data.device.name,
    profileId: data.device.profile_id,
  };
}

/** Devices of this profile. `token` is the device token. */
export const listDevices = (serverUrl: string, token: string) =>
  trpcQuery<DeviceRow[]>(serverUrl, token, 'auth.devices.list', {});

export const disconnectDevice = (serverUrl: string, token: string, id: string) =>
  trpcMutation<{ success: true }>(serverUrl, token, 'auth.devices.revoke', { id });
