/**
 * Live updates: reads `GET /events` (Server-Sent Events) with `fetch`, because
 * `EventSource` cannot send the token. Reconnects with growing pauses; polling
 * stays active as a fallback.
 */
import type { SyncNotification } from '@syncrohws/shared-types';
import { trimSlash } from './http';

const FIRST_PAUSE_MS = 1_000;
const LAST_PAUSE_MS = 60_000;
/** The server sends a heartbeat every 25 s. */
const SILENCE_MS = 70_000;

export interface LiveOptions {
  /** Asked before every connection, so a renewed token is picked up. */
  credentials: () => { serverUrl: string; token: string } | null;
  onStatus: (connected: boolean) => void;
  onChange: (notice: SyncNotification) => void;
}

export function startLive({ credentials, onStatus, onChange }: LiveOptions): () => void {
  let stopped = false;
  let pause = FIRST_PAUSE_MS;
  let connection: AbortController | null = null;
  let retry: ReturnType<typeof setTimeout> | null = null;

  async function connect(): Promise<void> {
    const target = credentials();
    if (!target) return;
    const controller = new AbortController();
    connection = controller;
    let silence: ReturnType<typeof setTimeout> | null = null;
    const alive = (): void => {
      if (silence) clearTimeout(silence);
      silence = setTimeout(() => controller.abort(), SILENCE_MS);
    };
    try {
      alive();
      const res = await fetch(`${trimSlash(target.serverUrl)}/events`, {
        headers: { Authorization: `Bearer ${target.token}` },
        signal: controller.signal,
      });
      // A server without live updates, or a rejected token: try rarely.
      if (res.status === 404 || res.status === 401) pause = LAST_PAUSE_MS;
      if (!res.ok || !res.body) return;
      pause = FIRST_PAUSE_MS;
      onStatus(true);

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        alive();
        buffer += decoder.decode(value, { stream: true });
        const messages = buffer.split('\n\n');
        buffer = messages.pop()!;
        for (const message of messages) {
          if (!message.startsWith('data: ')) continue;
          onChange(JSON.parse(message.slice(6)) as SyncNotification);
        }
      }
    } finally {
      if (silence) clearTimeout(silence);
      controller.abort();
    }
  }

  async function run(): Promise<void> {
    try {
      await connect();
    } catch {
      // Offline or cut off: polling covers the gap.
    }
    if (stopped) return;
    onStatus(false);
    retry = setTimeout(() => void run(), pause);
    pause = Math.min(pause * 2, LAST_PAUSE_MS);
  }

  void run();

  return () => {
    stopped = true;
    if (retry) clearTimeout(retry);
    connection?.abort();
    onStatus(false);
  };
}
