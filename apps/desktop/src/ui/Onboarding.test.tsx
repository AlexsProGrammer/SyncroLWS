import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useProfileStore } from '@/store/profileStore';
import { useWorkspaceStore } from '@/store/workspaceStore';
import { useConnectDialog } from './ConnectWizard';
import { Onboarding } from './Onboarding';

describe('first start', () => {
  afterEach(cleanup);

  it('asks for a name, a template and optionally a server', async () => {
    const createProfile = vi.fn(async () => ({ id: 'p1', name: 'Sam', color: '#000', mode: 'personal' as const }));
    const setActiveProfile = vi.fn(async () => {});
    const createWorkspace = vi.fn(async () => {});
    useProfileStore.setState({ createProfile, setActiveProfile, setGatePassed: vi.fn() });
    useWorkspaceStore.setState({ createWorkspace: createWorkspace as never });
    const view = render(<Onboarding onJoin={() => {}} />);

    fireEvent.change(view.getByLabelText('Your name'), { target: { value: 'Sam' } });
    fireEvent.click(view.getByText('Next'));
    fireEvent.click(view.getByText('School'));
    fireEvent.click(view.getByText('Next'));
    fireEvent.click(view.getByText('Skip'));

    await waitFor(() => expect(createWorkspace).toHaveBeenCalled());
    expect(createProfile).toHaveBeenCalledWith('Sam', expect.any(String), 'personal');
    expect(createWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'School', tools: ['notes', 'calendar', 'tasks', 'pomodoro'] }),
    );
    expect(useConnectDialog.getState().open).toBe(false);
  });
});
