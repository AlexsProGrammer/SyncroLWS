import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { describeDeletion } from './ToolDataDialog';
import { ErrorBoundary } from './ErrorBoundary';
import { reportError } from '@/core/errors';
import { eventBus } from '@/core/events';

(globalThis as Record<string, unknown>)['IS_REACT_ACT_ENVIRONMENT'] = true;

describe('describeDeletion', () => {
  it('says what is deleted and what stays', () => {
    const usage = { total: 42, byType: { task: 42 }, keptElsewhere: { calendar_event: 3, task: 1 } };
    expect(describeDeletion(usage, 'Sprint')).toBe(
      'This deletes 42 tasks in “Sprint”. 3 of them are also calendar events and will stay there. ' +
        '1 of them is also on another board and will stay there.',
    );
  });
});

describe('errors after startup', () => {
  it('announces an error once, not on every repeat', () => {
    const shown = vi.fn();
    eventBus.on('notification:show', shown);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    reportError(new Error('boom'));
    reportError(new Error('boom'));
    eventBus.off('notification:show', shown);
    vi.restoreAllMocks();
    expect(shown).toHaveBeenCalledTimes(1);
  });

  it('keeps a crashing tool from taking the rest down', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const Broken = (): never => {
      throw new Error('broken tool');
    };
    const host = document.createElement('div');
    const root = createRoot(host);
    await act(async () =>
      root.render(
        <>
          <p>sidebar</p>
          <ErrorBoundary name="Tasks">
            <Broken />
          </ErrorBoundary>
        </>,
      ),
    );
    expect(host.textContent).toContain('sidebar');
    expect(host.textContent).toContain('Tasks stopped working.');
    await act(async () => root.unmount());
    vi.restoreAllMocks();
  });
});
