import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { eventBus } from '@/core/events';
import { useEntityEvents } from './useEntityEvents';

(globalThis as Record<string, unknown>)['IS_REACT_ACT_ENVIRONMENT'] = true;

describe('useEntityEvents', () => {
  it('reloads once for several synced pages, and only for its own aspect type', async () => {
    const reload = vi.fn();
    function List(): null {
      useEntityEvents(reload, { aspectType: 'task' });
      return null;
    }
    const root = createRoot(document.createElement('div'));
    await act(async () => root.render(<List />));
    const wait = () => new Promise<void>((resolve) => setTimeout(resolve, 80));
    const synced = (aspectType: 'task' | 'note') =>
      eventBus.emit('sync:applied', { coreIds: ['a'], aspectTypes: [aspectType], relationIds: [] });

    synced('note');
    await wait();
    expect(reload).not.toHaveBeenCalled();

    synced('task');
    synced('task');
    await wait();
    expect(reload).toHaveBeenCalledTimes(1);
    await act(async () => root.unmount());
  });
});
