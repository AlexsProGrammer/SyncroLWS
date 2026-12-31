import React, { useEffect, useState, useRef, useMemo } from 'react';
import { Loader2 } from 'lucide-react';
import { useShortcutHelp, ShortcutHelp } from './ui/ShortcutHelp';
import { CommandPalette } from './ui/CommandPalette';
import { Sidebar, useEnabledTools } from './ui/Sidebar';
import { TodayView } from './ui/TodayView';
import { Toaster } from './ui/Toaster';
import { EntityDetailSheetHost } from './ui/components/EntityDetailSheetHost';
import { AddAspectDialogHost } from './ui/components/AddAspectDialogHost';
import { TimerHost } from './ui/components/TimerHost';
import { DeleteProjectDialog, ProjectMigration } from './ui/components/ProjectDialogs';
import { getTool, getToolByEntityType } from './registry/ToolRegistry';
import { eventBus } from './core/events';
import { announceRestoreResult, startBackupScheduler } from './core/backup';
import { ErrorBoundary } from './ui/components/ErrorBoundary';
import { EmptyEventsCleanup } from './ui/components/EmptyEventsCleanup';
import { useWorkspaceStore, type WorkspaceTool } from './store/workspaceStore';
import { useProfileStore } from './store/profileStore';
import { useSyncStore } from './store/syncStore';
import { useAppLockStore } from './core/lock';
import { ConnectDialog } from './ui/ConnectWizard';
import { AccessBanner } from './ui/AccessBanner';
import { LockScreen } from './ui/LockScreen';
import { ProfileGate } from './ui/ProfileGate';
import {
  ChangePasswordDialog,
} from './ui/AuthDialogs';
import { toast } from './ui/hooks/use-toast';
import { AppHeader } from './ui/shell/AppHeader';
import { useQuickCreateMenu } from './ui/shell/QuickCreate';
import { ConfirmDialogHost } from './ui/components/ConfirmDialog';
import { shortcutFor, TOOL_KEYS } from './core/shortcuts';
import { useNav } from './store/navStore';
import { useDetail } from './store/detailStore';
import { useConflictsDialog } from './ui/conflictsDialog';
import { t, setLanguage } from './i18n';
import { toolName } from './i18n/labels';
import { usePrefs } from './store/prefsStore';

import type { BaseEntity } from '@syncrohws/shared-types';

// Rarely opened, so they are loaded when first needed.
const lazyNamed = <K extends string>(load: () => Promise<Record<K, React.ComponentType>>, name: K) =>
  React.lazy(async () => ({ default: (await load())[name] }));
const SettingsView = lazyNamed(() => import('./ui/SettingsView'), 'SettingsView');
const SearchView = lazyNamed(() => import('./ui/SearchView'), 'SearchView');
const TrashView = lazyNamed(() => import('./ui/TrashView'), 'TrashView');
const ConflictsView = lazyNamed(() => import('./ui/ConflictsView'), 'ConflictsView');

const loading = (
  <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">…</div>
);

export default function App(): React.ReactElement {
  // A tool instance id, or 'today', 'search', 'trash', 'settings'.
  const activeView = useNav((s) => s.view);
  const setActiveView = useNav((s) => s.go);
  const detailEntity = useDetail((s) => s.entityId);
  const detailMode = useDetail((s) => s.mode);
  const conflictsOpen = useConflictsDialog((s) => s.open);
  const language = usePrefs((s) => s.language);
  useEffect(() => void setLanguage(language), [language]);

  // Opened entries are part of the history, and going back closes or reopens them.
  useEffect(() => {
    const offDetail = useDetail.subscribe((detail, before) => {
      if (detail.entityId === before.entityId || detail.entityId === useNav.getState().entry) return;
      if (detail.entityId) useNav.getState().visit(detail.entityId);
      else useNav.getState().closed();
    });
    const offNav = useNav.subscribe((nav, before) => {
      if (nav.entry === before.entry || nav.entry === useDetail.getState().entityId) return;
      if (nav.entry) useDetail.getState().open(nav.entry);
      else useDetail.getState().close();
    });
    return () => {
      offDetail();
      offNav();
    };
  }, []);
  const { enabledTools } = useEnabledTools();

  // Subscribe to workspace tools from the store (instance list)
  const workspaceTools = useWorkspaceStore((s) => s.workspaceTools);
  const loadWorkspaceTools = useWorkspaceStore((s) => s.loadWorkspaceTools);

  // Reload workspace tools when tool-added/removed events fire
  useEffect(() => {
    const handler = (): void => { void loadWorkspaceTools(); };
    eventBus.on('workspace:tool-added', handler);
    eventBus.on('workspace:tool-removed', handler);
    return () => {
      eventBus.off('workspace:tool-added', handler);
      eventBus.off('workspace:tool-removed', handler);
    };
  }, [loadWorkspaceTools]);

  // Load the views of the tools in this workspace while there is nothing else to do.
  useEffect(() => {
    const load = (): void => {
      for (const { tool_id } of workspaceTools) getTool(tool_id)?.preload?.();
    };
    if (typeof window.requestIdleCallback === 'function') {
      const handle = window.requestIdleCallback(load);
      return () => window.cancelIdleCallback(handle);
    }
    const timer = setTimeout(load, 1500);
    return () => clearTimeout(timer);
  }, [workspaceTools]);

  // Map: instanceId -> toolId (for renderedView resolution)
  const instanceMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const wt of workspaceTools) m.set(wt.id, wt.tool_id);
    return m;
  }, [workspaceTools]);

  // Keep a ref to workspaceTools for use inside stable event handlers
  const workspaceToolsRef = useRef<WorkspaceTool[]>(workspaceTools);
  workspaceToolsRef.current = workspaceTools;


  // Keep a ref to enabledTools so event handlers always see current value
  const enabledToolsRef = useRef(enabledTools);
  enabledToolsRef.current = enabledTools;

  // If activeView is a legacy tool.id (not an instance UUID), resolve to first matching instance
  useEffect(() => {
    if (['settings', 'search', 'today', 'trash'].includes(activeView)) return;
    if (instanceMap.has(activeView)) return; // already an instance UUID
    // It's a legacy tool.id string — find first matching instance
    const wt = workspaceTools.find((w) => w.tool_id === activeView);
    if (wt) {
      setActiveView(wt.id);
    } else if (workspaceTools.length > 0) {
      setActiveView(workspaceTools[0]!.id);
    }
  }, [activeView, instanceMap, workspaceTools]);

  // ── Stable one-time effect: keyboard, events, backup ──────────────────────
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const shortcut = shortcutFor(e);
      if (shortcut) {
        e.preventDefault();
        if (shortcut === 'palette') eventBus.emit('nav:open-command-palette', undefined);
        if (shortcut === 'create') useQuickCreateMenu.setState({ open: true });
        if (shortcut === 'back') useNav.getState().back();
        if (shortcut === 'forward') useNav.getState().forward();
        if (shortcut === 'help') useShortcutHelp.setState({ open: true });
        return;
      }
      // Ctrl+number → the tool with this shortcut
      if (e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && TOOL_KEYS.test(e.key)) {
        e.preventDefault();
        for (const wt of workspaceToolsRef.current) {
          try {
            if ((JSON.parse(wt.config || '{}') as { shortcut?: string }).shortcut === e.key) {
              useNav.getState().go(wt.id);
              return;
            }
          } catch {
            /* a broken setting is not a shortcut */
          }
        }
      }
    };
    window.addEventListener('keydown', onKey);

    // nav:open-entity → switch to first workspace tool instance of the matching type
    const onOpenEntity = ({ type }: { id: string; type: BaseEntity['type'] }): void => {
      try {
        const tool = getToolByEntityType(type) ?? enabledToolsRef.current.find((t) => t.entityTypes?.includes(type));
        if (!tool) return;
        const wts = workspaceToolsRef.current;
        const wt = wts.find((w) => w.tool_id === tool.id);
        if (wt) useNav.getState().go(wt.id);
      } catch (err) {
        console.error('[app] nav:open-entity failed:', err);
      }
    };
    eventBus.on('nav:open-entity', onOpenEntity);

    // deeplink:received → parse syncrohws:// URLs and route accordingly
    const onDeepLink = ({ path, params }: { path: string; params: Record<string, string> }): void => {
      console.log('[deep-link] App received:', path, params);

      // /entity/<type>/<id> — switch to matching tool tab AND open the universal detail sheet
      const entityMatch = path.match(/^\/entity\/([^/]+)\/([^/]+)/);
      if (entityMatch && entityMatch[1] && entityMatch[2]) {
        const type = entityMatch[1] as BaseEntity['type'];
        const id = entityMatch[2];
        eventBus.emit('nav:open-entity', { id, type });
        eventBus.emit('nav:open-detail-sheet', { id });
        return;
      }

      // /workspace/<id> — switch active workspace (no-op if already active or missing).
      const workspaceMatch = path.match(/^\/workspace\/([^/]+)/);
      if (workspaceMatch && workspaceMatch[1]) {
        const id = workspaceMatch[1];
        const state = useWorkspaceStore.getState();
        if (state.activeWorkspaceId !== id && state.workspaces.some((w) => w.id === id)) {
          void state.switchWorkspace(id);
        } else if (!state.workspaces.some((w) => w.id === id)) {
          eventBus.emit('notification:show', {
            title: t('Workspace not found'),
            body: t('No workspace with id {{id}} in this profile.', { id: id.slice(0, 8) }),
            type: 'warning',
          });
        }
        return;
      }

      // /share/<token> — Phase M will resolve share-link tokens. For now just notify.
      const shareMatch = path.match(/^\/share\/([^/]+)/);
      if (shareMatch && shareMatch[1]) {
        eventBus.emit('notification:show', {
          title: t('Share link received'),
          body: t('Share links open in the web portal.'),
          type: 'info',
        });
        return;
      }

      console.warn('[deep-link] unhandled URL', path, params);
    };
    eventBus.on('deeplink:received', onDeepLink);

    // Backup scheduler
    const stopBackup = startBackupScheduler();

    // Profile switch → back to the start page
    const onProfileSwitched = (): void => {
      useDetail.getState().close();
      useNav.getState().reset();
    };
    eventBus.on('profile:switched', onProfileSwitched);

    // New workspace with seeded tools → back to the start page
    const onToolsSeeded = (): void => useNav.getState().reset();
    eventBus.on('workspace:tools-seeded', onToolsSeeded);
    const onWorkspace = (): void => {
      const { view } = useNav.getState();
      useDetail.getState().close();
      useNav.getState().reset();
      if (view === 'settings') useNav.getState().go('settings');
    };
    eventBus.on('workspace:switched', onWorkspace);

    return () => {
      window.removeEventListener('keydown', onKey);
      eventBus.off('nav:open-entity', onOpenEntity);
      eventBus.off('deeplink:received', onDeepLink);
      eventBus.off('profile:switched', onProfileSwitched);
      eventBus.off('workspace:tools-seeded', onToolsSeeded);
      eventBus.off('workspace:switched', onWorkspace);
      stopBackup();
    };
  }, []); // stable — no deps, uses refs for mutable state

  // Resolve the active view's component (memoized to avoid unnecessary remounts)
  const renderedView = useMemo(() => {
    if (activeView === 'settings') return <SettingsView />;
    if (activeView === 'search') return <SearchView />;
    if (activeView === 'today') return <TodayView />;
    if (activeView === 'trash') return <TrashView />;
    // Resolve instance UUID → tool_id → component
    const toolId = instanceMap.get(activeView);
    const tool = toolId ? getTool(toolId) : getTool(activeView); // fallback for legacy strings
    if (tool) {
      const Component = tool.component;
      return (
        <Component toolInstanceId={activeView} />
      );
    }
    return <SettingsView />;
  }, [activeView, instanceMap]);

  // Display name for the header
  const activeWt = workspaceTools.find((wt) => wt.id === activeView);
  const headerTitle =
    activeView === 'today'
      ? t('Today')
      : activeView === 'settings'
        ? t('Settings')
        : activeView === 'search'
          ? t('Search & Tags')
          : activeView === 'trash'
            ? t('Trash')
            : (activeWt?.name ?? toolName(activeView));

  const workspaceLoading = useWorkspaceStore((s) => s.loading);
  const profileSwitching = useProfileStore((s) => s.switching);
  // Wire notification:show event bus → toast UI
  useEffect(() => {
    const onNotification = ({ title, body, type }: { title: string; body: string; type: 'info' | 'warning' | 'error' }): void => {
      const variant = type === 'error' ? 'destructive' as const
        : type === 'warning' ? 'warning' as const
        : 'default' as const;
      toast({ title, description: body, variant });
    };
    eventBus.on('notification:show', onNotification);
    void announceRestoreResult().catch((err) => console.error('[backup]', err));
    return () => { eventBus.off('notification:show', onNotification); };
  }, []);

  // ── Phase T: app lock gate ───────────────────────────────────────────────────
  const locked = useAppLockStore((s) => s.locked);

  // ── ProfileGate: per-session authentication gate ──────────────────────────
  const gatePassed = useProfileStore((s) => s.gatePassed);

  // ── Phase S: enterprise auth (forced pw-change only; login is in ProfileGate) ──
  const userToken = useSyncStore((s) => s.userToken);
  const mustChangePassword = useSyncStore((s) => s.mustChangePassword);
  const readonly = useSyncStore((s) => s.readonly);

  const showForcedChange = !!userToken && mustChangePassword;
  const [showVoluntaryChange, setShowVoluntaryChange] = useState(false);

  // A rejected or expired session. Unsent changes stay where they are.
  useEffect(() => {
    const onExpired = (): void => {
      // Don't clear during pw change — user is mid-flow.
      if (useSyncStore.getState().mustChangePassword) return;
      const profiles = useProfileStore.getState();
      // The gate asks for what it needs itself.
      if (!profiles.gatePassed) return;
      const id = profiles.activeProfileId;
      const profile = profiles.profiles.find((p) => p.id === id);
      if (profile?.mode !== 'enterprise') {
        // The device was disconnected: keep working locally.
        useSyncStore.getState().clearPairing();
        useSyncStore.getState().setReadonly(false);
        toast({
          title: t('This device was disconnected'),
          description: t('Your data stays here. Connect again under Settings → Sync.'),
          variant: 'warning',
        });
        return;
      }
      useSyncStore.getState().expireUserSession(id ?? undefined);
      if (id) void profiles.lockToProfile(id);
      toast({
        title: t('Session expired'),
        description: t('Enter your password to continue.'),
        variant: 'warning',
      });
    };
    const onOpenChangePw = (): void => setShowVoluntaryChange(true);
    eventBus.on('auth:expired', onExpired);
    eventBus.on('settings:open-tab', (tab: string) => {
      if (tab === 'change-password') setShowVoluntaryChange(true);
    });
    return () => {
      eventBus.off('auth:expired', onExpired);
      eventBus.off('settings:open-tab', onOpenChangePw);
    };
  }, []);

  // While the app is locked, render only the lock screen — no main UI, no
  // auth dialogs, no command palette, no anything.
  if (locked) {
    return (
      <>
        <LockScreen />
        <Toaster />
      </>
    );
  }

  // ProfileGate: authenticate before the main UI loads.
  if (!gatePassed) {
    return (
      <>
        <ProfileGate />
        <Toaster />
      </>
    );
  }

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-background text-foreground">
      <Sidebar active={activeView} onNavigate={setActiveView} />

      <main className={`flex min-w-0 flex-1 flex-col overflow-hidden ${detailEntity && detailMode === 'page' ? 'hidden' : ''}`}>
        <AppHeader title={headerTitle} />
        {readonly && (
          <p role="status" className="border-b border-border bg-amber-500/10 px-4 py-1 text-xs text-amber-700 dark:text-amber-400">
            {t('Read-only — sign in to resume sync')}
          </p>
        )}
        {workspaceLoading && (
          <p role="status" className="px-4 py-1 text-xs text-muted-foreground">{t('Loading…')}</p>
        )}

        <AccessBanner />

        <div className="flex flex-1 overflow-auto">
          {profileSwitching ? (
            <div className="flex flex-1 items-center justify-center gap-3 text-muted-foreground">
              <Loader2 className="h-8 w-8 motion-safe:animate-spin" aria-hidden />
              <span className="text-sm">{t('Switching profile…')}</span>
            </div>
          ) : (
            <ErrorBoundary key={activeView} name={headerTitle}>
              <React.Suspense fallback={loading}>{renderedView}</React.Suspense>
            </ErrorBoundary>
          )}
        </div>
      </main>

      <ErrorBoundary name={t('The detail view')}>
        <EntityDetailSheetHost />
      </ErrorBoundary>

      {/* ── Global overlays ─────────────────────────────────────────────── */}
      <CommandPalette />
      {conflictsOpen && (
        <React.Suspense fallback={null}>
          <ConflictsView />
        </React.Suspense>
      )}
      <ConnectDialog />
      <Toaster />
      <ConfirmDialogHost />
      <ShortcutHelp />
      <EmptyEventsCleanup />
      <AddAspectDialogHost />
      <TimerHost />
      <ProjectMigration />
      <DeleteProjectDialog />
      <ChangePasswordDialog
        open={showForcedChange || showVoluntaryChange}
        forced={showForcedChange}
        onClose={() => setShowVoluntaryChange(false)}
      />    </div>
  );
}
