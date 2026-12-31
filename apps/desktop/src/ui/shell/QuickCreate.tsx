/** “+ New”: everything the tools can create from a single line of text. */
import * as React from 'react';
import { create } from 'zustand';
import { Plus } from 'lucide-react';
import { getQuickCreators, type QuickCreator } from '@/registry/capabilities';
import { useContextStore } from '@/store/contextStore';
import { useNav } from '@/store/navStore';
import { useWorkspaceStore } from '@/store/workspaceStore';
import { run } from '@/core/feedback';
import { eventBus } from '@/core/events';
import { keysOf } from '@/core/shortcuts';
import { t } from '@/i18n';
import { Button } from '@/ui/components/button';
import { promptText } from '@/ui/components/ConfirmDialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/ui/components/dropdown-menu';

/** `Mod+N` opens the menu from anywhere. */
export const useQuickCreateMenu = create<{ open: boolean }>(() => ({ open: false }));

export async function createFromText(creator: QuickCreator & { toolId: string }): Promise<void> {
  const text = await promptText({ title: t('New {{kind}}', { kind: creator.label }), confirm: t('Create') });
  if (!text?.trim()) return;
  const instance = useWorkspaceStore.getState().workspaceTools.find((w) => w.id === useNav.getState().view);
  const id = await run(
    () =>
      creator.create(text.trim(), {
        projectId: useContextStore.getState().projectId ?? undefined,
        // The board or calendar that is open, if it is of this tool.
        toolInstanceId: instance?.tool_id === creator.toolId ? instance.id : undefined,
      }),
    { error: t("It couldn't be created. Please try again.") },
  );
  if (id) eventBus.emit('nav:open-detail-sheet', { id, initialAspectType: creator.aspectType });
}

export function QuickCreate(): React.ReactElement {
  const open = useQuickCreateMenu((s) => s.open);
  return (
    <DropdownMenu open={open} onOpenChange={(next) => useQuickCreateMenu.setState({ open: next })}>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" className="h-8 gap-1" title={`${t('New entry')} (${keysOf('create')})`} aria-label={t('New entry')}>
          <Plus className="h-4 w-4" aria-hidden />
          <span className="hidden min-[1100px]:inline">{t('New')}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {getQuickCreators().map((creator) => (
          <DropdownMenuItem key={creator.toolId} onSelect={() => void createFromText(creator)}>
            {creator.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
