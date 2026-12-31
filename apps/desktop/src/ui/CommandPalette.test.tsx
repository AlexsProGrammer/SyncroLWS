import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const ftsSearch = vi.hoisted(() => vi.fn());
vi.mock('@/core/db', async (original) => ({ ...(await original<object>()), ftsSearch }));
vi.mock('@/core/entityStore', async (original) => ({
  ...(await original<object>()),
  getEntity: async () => null,
  getEntities: async (ids: string[]) =>
    ids.map((id) => ({ core: { id, title: id, description: '' }, aspects: [] })),
}));

import { eventBus } from '@/core/events';
import { CommandPalette } from './CommandPalette';

describe('command palette', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('searches after the typing stops and ignores late answers', async () => {
    vi.useFakeTimers();
    globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never;
    Element.prototype.scrollIntoView ??= () => {};
    let slow!: (value: unknown) => void;
    ftsSearch.mockImplementation((q: string) =>
      q === 'old' ? new Promise((resolve) => (slow = resolve)) : Promise.resolve([{ id: 'new-hit', snippet: null }]),
    );
    const view = render(<CommandPalette />);
    act(() => eventBus.emit('nav:open-command-palette', undefined));
    const input = view.getByPlaceholderText(/Search notes/);
    const type = (value: string) => fireEvent.change(input, { target: { value } });

    type('o');
    type('ol');
    type('old');
    await act(() => vi.advanceTimersByTimeAsync(149));
    expect(ftsSearch).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(ftsSearch).toHaveBeenCalledTimes(1);

    type('new');
    await act(() => vi.advanceTimersByTimeAsync(150));
    await act(async () => slow([{ id: 'old-hit', snippet: null }]));
    expect(view.queryByText('old-hit')).toBeNull();
    expect(view.getByText('new-hit')).toBeTruthy();
  });
});
