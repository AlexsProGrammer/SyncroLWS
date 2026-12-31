import { describe, expect, it, vi } from 'vitest';
import { run } from './feedback';
import { toast } from '@/ui/hooks/use-toast';

vi.mock('@/ui/hooks/use-toast', () => ({ toast: vi.fn() }));

describe('run', () => {
  it('returns the result and says nothing', async () => {
    expect(await run(async () => 1, { error: 'no' })).toBe(1);
    expect(toast).not.toHaveBeenCalled();
  });

  it('shows the message with details and retries on request', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const action = vi.fn().mockRejectedValueOnce(new Error('disk full')).mockResolvedValue(2);

    expect(await run(action, { error: "The event couldn't be saved.", retry: true })).toBeUndefined();
    const shown = vi.mocked(toast).mock.calls[0]![0];
    expect(shown.title).toBe("The event couldn't be saved.");
    expect(shown.details).toContain('disk full');

    shown.actions![0]!.onClick();
    await vi.waitFor(() => expect(action).toHaveBeenCalledTimes(2));
  });
});
