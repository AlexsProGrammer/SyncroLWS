/** All shortcuts, opened with `?`. */
import { toolName } from '@/i18n/labels';
import * as React from 'react';
import { create } from 'zustand';
import { formatKeys, SHORTCUTS } from '@/core/shortcuts';
import { useWorkspaceStore } from '@/store/workspaceStore';
import { t } from '@/i18n';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from './components/dialog';

export const useShortcutHelp = create<{ open: boolean }>(() => ({ open: false }));

export function ShortcutHelp(): React.ReactElement {
  const open = useShortcutHelp((s) => s.open);
  const tools = useWorkspaceStore((s) => s.workspaceTools);
  const rows: [string, string][] = [
    ...SHORTCUTS.map((s): [string, string] => [s.label(), formatKeys(s.keys)]),
    ...tools.flatMap((tool): [string, string][] => {
      const key = (JSON.parse(tool.config || '{}') as { shortcut?: string }).shortcut;
      return key ? [[t('Open {{name}}', { name: toolName(tool.id, tool.name) }), formatKeys(`Mod+${key}`)]] : [];
    }),
  ];
  return (
    <Dialog open={open} onOpenChange={(next) => useShortcutHelp.setState({ open: next })}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t('Keyboard shortcuts')}</DialogTitle>
        </DialogHeader>
        <dl className="mt-3 space-y-1 text-sm">
          {rows.map(([label, keys]) => (
            <div key={label + keys} className="flex justify-between gap-4">
              <dt>{label}</dt>
              <dd>
                <kbd className="rounded border border-border px-1.5 text-xs">{keys}</kbd>
              </dd>
            </div>
          ))}
        </dl>
      </DialogContent>
    </Dialog>
  );
}
