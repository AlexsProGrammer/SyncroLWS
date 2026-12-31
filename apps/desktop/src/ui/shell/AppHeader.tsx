/** Back and forward, where you are, search, timer, “New”, sync and profile. */
import * as React from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, Search } from 'lucide-react';
import { useNav } from '@/store/navStore';
import { useWorkspaceStore } from '@/store/workspaceStore';
import { useProfileStore } from '@/store/profileStore';
import { eventBus } from '@/core/events';
import { keysOf } from '@/core/shortcuts';
import { t } from '@/i18n';
import { IconButton } from '@/ui/components/IconButton';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/ui/components/dropdown-menu';
import { TimerWidget } from './TimerWidget';
import { QuickCreate } from './QuickCreate';
import { SyncStatus } from './SyncStatus';

function Crumb({
  label,
  items,
  onSelect,
  children,
}: {
  label: string;
  items: { id: string; name: string }[];
  onSelect: (id: string) => void;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className="flex h-8 items-center gap-1 rounded-md px-2 text-sm hover:bg-accent" aria-label={label} title={label}>
          {children}
          <ChevronDown className="h-3 w-3 text-muted-foreground" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-80 overflow-y-auto">
        {items.map((item) => (
          <DropdownMenuItem key={item.id} onSelect={() => onSelect(item.id)}>
            {item.name}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function AppHeader({ title }: { title: string }): React.ReactElement {
  const past = useNav((s) => s.past.length);
  const future = useNav((s) => s.future.length);
  const workspaces = useWorkspaceStore((s) => s.workspaces);
  const workspace = useWorkspaceStore((s) => s.workspaces.find((w) => w.id === s.activeWorkspaceId));
  const tools = useWorkspaceStore((s) => s.workspaceTools);
  const profile = useProfileStore((s) => s.profiles.find((p) => p.id === s.activeProfileId));

  const views = [
    { id: 'today', name: t('Today') },
    ...tools.map((w) => ({ id: w.id, name: w.name })),
    { id: 'search', name: t('Search & Tags') },
    { id: 'trash', name: t('Trash') },
    { id: 'settings', name: t('Settings') },
  ];

  return (
    <header className="flex h-12 shrink-0 items-center gap-1 border-b border-border px-2">
      <IconButton label={`${t('Back')} (${keysOf('back')})`} disabled={past === 0} onClick={() => useNav.getState().back()}>
        <ChevronLeft className="h-4 w-4" aria-hidden />
      </IconButton>
      <IconButton label={`${t('Forward')} (${keysOf('forward')})`} disabled={future === 0} onClick={() => useNav.getState().forward()}>
        <ChevronRight className="h-4 w-4" aria-hidden />
      </IconButton>

      <nav aria-label={t('Where you are')} className="flex min-w-0 items-center">
        {workspace && (
          <>
            <Crumb
              label={t('Switch workspace')}
              items={workspaces.map((w) => ({ id: w.id, name: w.name }))}
              onSelect={(id) => void useWorkspaceStore.getState().switchWorkspace(id)}
            >
              <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ backgroundColor: workspace.color }} aria-hidden />
              <span className="max-w-[120px] truncate text-muted-foreground">{workspace.name}</span>
            </Crumb>
            <span className="text-muted-foreground" aria-hidden>/</span>
          </>
        )}
        <Crumb label={t('Open another tool')} items={views} onSelect={(id) => useNav.getState().go(id)}>
          <h1 className="max-w-[160px] truncate font-medium">{title}</h1>
        </Crumb>
      </nav>

      <button
        type="button"
        onClick={() => eventBus.emit('nav:open-command-palette', undefined)}
        className="mx-auto flex h-8 min-w-8 items-center gap-2 rounded-md border border-border px-2 text-sm text-muted-foreground hover:bg-accent min-[1100px]:w-64"
        aria-label={t('Search or run a command')}
        title={`${t('Search or run a command')} (${keysOf('palette')})`}
      >
        <Search className="h-4 w-4" aria-hidden />
        <span className="hidden flex-1 truncate text-left min-[1100px]:inline">{t('Search or run a command…')}</span>
        <kbd className="hidden text-xs min-[1100px]:inline">{keysOf('palette')}</kbd>
      </button>

      <TimerWidget />
      <QuickCreate />
      <SyncStatus />
      {profile && (
        <span
          className="ml-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold text-white"
          style={{ backgroundColor: profile.color ?? '#4f46e5' }}
          title={profile.name}
          role="img"
          aria-label={t('Profile {{name}}', { name: profile.name })}
        >
          {profile.name.slice(0, 2).toUpperCase()}
        </span>
      )}
    </header>
  );
}
