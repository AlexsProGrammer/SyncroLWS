/** Errors after startup: log them and show a short notice; the app keeps running. */
import { t } from '@/i18n';
import { eventBus } from './events';

const REPEAT_AFTER_MS = 10_000;
const lastShown = new Map<string, number>();

export function reportError(error: unknown): void {
  console.error('[error]', error);
  const message = error instanceof Error ? error.message : String(error);
  // A harmless browser notice that arrives as an error event.
  if (message.includes('ResizeObserver loop')) return;

  const now = Date.now();
  if (now - (lastShown.get(message) ?? -Infinity) < REPEAT_AFTER_MS) return;
  lastShown.set(message, now);
  eventBus.emit('notification:show', { title: t('Something went wrong'), body: message, type: 'error' });
}

export function installErrorHandlers(): void {
  window.addEventListener('error', (e) => reportError(e.error ?? e.message));
  window.addEventListener('unhandledrejection', (e) => reportError(e.reason));
}
