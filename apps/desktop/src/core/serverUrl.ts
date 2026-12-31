import { t } from '@/i18n';
/**
 * Which server addresses the app may talk to. The CSP in `tauri.conf.json`
 * allows HTTPS everywhere and plain HTTP only for this machine; a blocked
 * request only shows up as a generic network error, so forms check this first.
 */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

/** Returns a message for the user, or `null` if the address can be used. */
export function getServerUrlError(serverUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(serverUrl.trim());
  } catch {
    return 'Enter a full address, for example https://sync.example.com';
  }
  if (url.protocol === 'https:') return null;
  if (url.protocol === 'http:') {
    return LOCAL_HOSTS.has(url.hostname)
      ? null
      : t('This server needs HTTPS. Plain http:// only works for localhost and 127.0.0.1.');
  }
  return t('The server address must start with https://');
}
