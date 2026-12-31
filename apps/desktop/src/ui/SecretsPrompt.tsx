/** Asked once if the system has no keychain (some Linux installations). */
import * as React from 'react';
import { chooseFallback } from '@/core/secrets';
import { Button } from './components/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './components/dialog';

export function SecretsPrompt({ needed }: { needed: boolean }): React.ReactElement | null {
  const [open, setOpen] = React.useState(needed);
  const [error, setError] = React.useState('');

  async function choose(mode: 'file' | 'memory'): Promise<void> {
    try {
      await chooseFallback(mode);
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>No keychain found</DialogTitle>
          <DialogDescription>
            SyncroLWS keeps you signed in with a token. This system has no keychain to protect it.
          </DialogDescription>
        </DialogHeader>
        <Button onClick={() => void choose('file')}>Store it in a file only my user can read</Button>
        <Button variant="outline" onClick={() => void choose('memory')}>
          Don't store it; I sign in or connect again after each start
        </Button>
        {error && <p className="text-xs text-destructive">{error}</p>}
      </DialogContent>
    </Dialog>
  );
}
