import { t } from '@/i18n';
/** tRPC over plain `fetch`. */

interface TRPCEnvelope<T> {
  result?: { data: T };
  error?: { message?: string; code?: number };
}

/** HTTP 401: the engine switches to read-only mode. */
export class AuthRejectedError extends Error {
  constructor() {
    super('Authentication rejected by server.');
    this.name = 'AuthRejectedError';
  }
}

export const trimSlash = (url: string): string => url.replace(/\/$/, '');

async function unwrap<T>(res: Response): Promise<T> {
  if (res.status === 401) throw new AuthRejectedError();
  const json = (await res.json()) as TRPCEnvelope<T>;
  if (!res.ok || json.error) {
    throw new Error(json.error?.message ?? `HTTP ${res.status}`);
  }
  if (!json.result) throw new Error(t('Malformed tRPC response (no result)'));
  return json.result.data;
}

export async function trpcQuery<T>(
  baseUrl: string,
  token: string,
  procedure: string,
  input: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const query = encodeURIComponent(JSON.stringify(input));
  return unwrap<T>(
    await fetch(`${trimSlash(baseUrl)}/trpc/${procedure}?input=${query}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
      signal,
    }),
  );
}

export async function trpcMutation<T>(
  baseUrl: string,
  token: string,
  procedure: string,
  input: unknown,
): Promise<T> {
  return unwrap<T>(
    await fetch(`${trimSlash(baseUrl)}/trpc/${procedure}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(input),
    }),
  );
}
