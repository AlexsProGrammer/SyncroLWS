/** The app's own dialogs in place of `window.confirm` and `window.prompt`. */
import * as React from 'react';
import { create } from 'zustand';
import { Button } from './button';
import { Input } from './input';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './dialog';
import { t } from '@/i18n';

export interface ConfirmRequest {
  title: string;
  description?: string;
  /** Text of the button that goes ahead. */
  confirm?: string;
  /** Red button. Default true. */
  destructive?: boolean;
  /** Ask for this text before the button works (large deletions). */
  typeToConfirm?: string;
}

export interface PromptRequest {
  title: string;
  label?: string;
  value?: string;
  confirm?: string;
}

type Pending =
  | ({ kind: 'confirm'; done: (ok: boolean) => void } & ConfirmRequest)
  | ({ kind: 'prompt'; done: (value: string | null) => void } & PromptRequest);

const useDialogs = create<{ pending: Pending | null }>(() => ({ pending: null }));

function settle(pending: Pending, ok: boolean, value = ''): void {
  useDialogs.setState({ pending: null });
  if (pending.kind === 'confirm') pending.done(ok);
  else pending.done(ok ? value : null);
}

export function confirmAction(request: ConfirmRequest): Promise<boolean> {
  return new Promise((done) => useDialogs.setState({ pending: { kind: 'confirm', done, ...request } }));
}

/** `null` if cancelled. */
export function promptText(request: PromptRequest): Promise<string | null> {
  return new Promise((done) => useDialogs.setState({ pending: { kind: 'prompt', done, ...request } }));
}

export function ConfirmDialogHost(): React.ReactElement | null {
  const pending = useDialogs((s) => s.pending);
  const [value, setValue] = React.useState('');
  React.useEffect(() => {
    setValue(pending?.kind === 'prompt' ? (pending.value ?? '') : '');
  }, [pending]);
  if (!pending) return null;

  const blocked = pending.kind === 'confirm' && !!pending.typeToConfirm && value !== pending.typeToConfirm;
  return (
    <Dialog open onOpenChange={(open) => !open && settle(pending, false)}>
      <DialogContent className="max-w-sm">
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!blocked) settle(pending, true, value);
          }}
        >
          <DialogHeader>
            <DialogTitle>{pending.title}</DialogTitle>
            {pending.kind === 'confirm' && pending.description && (
              <DialogDescription>{pending.description}</DialogDescription>
            )}
          </DialogHeader>
          {pending.kind === 'prompt' && (
            <Input autoFocus aria-label={pending.label ?? pending.title} value={value} onChange={(e) => setValue(e.target.value)} />
          )}
          {pending.kind === 'confirm' && pending.typeToConfirm && (
            <label className="text-sm">
              {t('Type “{{name}}” to confirm.', { name: pending.typeToConfirm })}
              <Input autoFocus className="mt-1" value={value} onChange={(e) => setValue(e.target.value)} />
            </label>
          )}
          <DialogFooter className="gap-2">
            <Button type="button" variant="ghost" onClick={() => settle(pending, false)}>
              {t('Cancel')}
            </Button>
            <Button
              type="submit"
              disabled={blocked}
              variant={pending.kind === 'confirm' && pending.destructive !== false ? 'destructive' : 'default'}
              autoFocus={pending.kind === 'confirm' && !pending.typeToConfirm}
            >
              {pending.confirm ?? t('OK')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
