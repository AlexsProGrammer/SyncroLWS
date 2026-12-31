import * as React from 'react';
import { useProfileStore, type Profile } from '@/store/profileStore';
import { Button } from './components/button';
import { Input } from './components/input';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './components/dialog';

export function DeleteProfileDialog({
  profile,
  onClose,
}: {
  profile: Profile;
  onClose: () => void;
}): React.ReactElement {
  const [typed, setTyped] = React.useState('');
  const [backup, setBackup] = React.useState(true);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');

  async function remove(): Promise<void> {
    setBusy(true);
    setError('');
    try {
      await useProfileStore.getState().removeProfile(profile.id, { backup });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Delete profile “{profile.name}”</DialogTitle>
          <DialogDescription>
            All its workspaces and files are removed from this device. Data on a server stays there.
          </DialogDescription>
        </DialogHeader>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={backup} onChange={(e) => setBackup(e.target.checked)} />
          Create a backup first (kept in the backups folder)
        </label>
        <label className="flex flex-col gap-1.5 text-sm">
          Type the profile name to confirm
          <Input value={typed} onChange={(e) => setTyped(e.target.value)} />
        </label>
        {error && <p className="text-xs text-destructive">{error}</p>}
        <Button variant="destructive" disabled={busy || typed !== profile.name} onClick={() => void remove()}>
          {busy ? 'Deleting…' : 'Delete profile'}
        </Button>
      </DialogContent>
    </Dialog>
  );
}
