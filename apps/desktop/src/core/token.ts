/** Reading (not verifying) what the server wrote into a token. */

/** ISO time at which a JWT expires, or null if it does not say. */
export function tokenExpiry(token: string): string | null {
  try {
    const payload = token.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/');
    const { exp } = JSON.parse(atob(payload)) as { exp?: number };
    return exp ? new Date(exp * 1000).toISOString() : null;
  } catch {
    return null;
  }
}

export function isTokenValid(token: string, expiresAt: string | null): boolean {
  // Sessions saved by older versions have no expiry: read it from the token.
  const exp = Date.parse(expiresAt ?? tokenExpiry(token) ?? '');
  return !!token && !Number.isNaN(exp) && Date.now() < exp - 30_000;
}
