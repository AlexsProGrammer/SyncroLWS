import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useAppLockStore } from '@/core/lock';
import { LockScreen } from './LockScreen';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('LockScreen', () => {
  it('accepts input again after the waiting time', async () => {
    vi.useFakeTimers();
    useAppLockStore.setState({ failedAttempts: 2, unlock: async () => false });
    render(<LockScreen />);
    const input = screen.getByPlaceholderText<HTMLInputElement>('App password');

    fireEvent.change(input, { target: { value: 'wrong' } });
    await act(async () => fireEvent.submit(input.closest('form')!));
    expect(input.disabled).toBe(true);

    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(input.disabled).toBe(false);
  });
});
