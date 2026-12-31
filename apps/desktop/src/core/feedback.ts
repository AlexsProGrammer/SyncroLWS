/**
 * Say what happened when something fails: a clear message for the user, the
 * technical details behind it, and “Retry” where that makes sense.
 */
import { toast } from '@/ui/hooks/use-toast';
import { t } from '@/i18n';

export const detailsOf = (err: unknown): string =>
  err instanceof Error ? (err.stack ?? err.message) : String(err);

/** One message per failure text at a time, so a broken list does not flood the screen. */
const recent = new Map<string, number>();

export function reportError(message: string, err: unknown, retry?: () => void): void {
  console.error(message, err);
  const now = Date.now();
  if (!retry && now - (recent.get(message) ?? 0) < 3000) return;
  recent.set(message, now);
  toast({
    title: message,
    variant: 'destructive',
    // Messages that do not say what to do get the usual advice.
    description: message.includes('.') ? undefined : t('Please try again.'),
    duration: 10_000,
    details: detailsOf(err),
    actions: retry ? [{ label: t('Retry'), onClick: retry }] : undefined,
  });
}

export interface RunOptions {
  /** What happened and what to do, e.g. “The event couldn't be saved. Please try again.” */
  error: string;
  success?: string;
  /** Offer “Retry”, which runs the action again. */
  retry?: boolean;
}

/** Run an action of the user. Returns `undefined` if it failed. */
export async function run<T>(action: () => Promise<T>, options: RunOptions): Promise<T | undefined> {
  try {
    const result = await action();
    if (options.success) toast({ title: options.success, variant: 'success' });
    return result;
  } catch (err) {
    reportError(options.error, err, options.retry ? () => void run(action, options) : undefined);
    return undefined;
  }
}
