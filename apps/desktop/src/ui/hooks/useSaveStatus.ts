/** “Saving…”, “Saved” or “Couldn't save”, taken from the real result of the writes. */
import * as React from 'react';

export type SaveStatus = 'idle' | 'saving' | 'saved' | 'error';

export function useSaveStatus() {
  const [status, setStatus] = React.useState<SaveStatus>('idle');
  const running = React.useRef(0);
  /** Writes that failed, newest per key. A later success of the same key clears it. */
  const failed = React.useRef(new Map<string, () => Promise<unknown>>());

  const track = React.useCallback(async (key: string, save: () => Promise<unknown>): Promise<void> => {
    running.current++;
    setStatus('saving');
    try {
      await save();
      failed.current.delete(key);
    } catch (err) {
      console.error('[save]', key, err);
      failed.current.set(key, save);
    } finally {
      running.current--;
      if (running.current === 0) setStatus(failed.current.size > 0 ? 'error' : 'saved');
    }
  }, []);

  const retry = React.useCallback(async (): Promise<void> => {
    for (const [key, save] of [...failed.current]) await track(key, save);
  }, [track]);

  const reset = React.useCallback(() => {
    failed.current.clear();
    setStatus('idle');
  }, []);

  return { status, track, retry, reset };
}
