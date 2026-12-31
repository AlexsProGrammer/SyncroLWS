import {
  ArrowRight as IconArrowRight,
  ChevronDown as IconChevronDown,
  ChevronLeft,
  Copy as IconCopy,
  Folder as IconFolder,
  FolderPlus as IconFolderPlus,
  LogOut as IconLogOut,
  Moon as IconMoon,
  MoreHorizontal as IconMore,
  Pencil as IconEdit,
  Pin,
  Plus as IconPlus,
  Search as IconSearch,
  Settings as IconSettings,
  Sun,
  Trash2 as IconTrash,
  Users as IconUsers,
} from 'lucide-react';
import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { cn } from '@/lib/utils';
import { eventBus } from '@/core/events';
import { getAllTools, getTool, type Tool } from '@/registry/ToolRegistry';
import { getDB, getWorkspaceDB } from '@/core/db';
import { deleteToolInstanceData, moveToolInstanceData } from '@/core/entityStore';
import { arrangeTools, useSidebar, MAX_SIDEBAR_WIDTH, MIN_SIDEBAR_WIDTH } from '@/store/sidebarStore';
import { TEMPLATES, type TemplateId } from '@/core/templates';
import { TemplatePicker } from './TemplatePicker';
import { promptText } from './components/ConfirmDialog';
import { reportError, run } from '@/core/feedback';
import { formatKeys, keysOf } from '@/core/shortcuts';
import { toolDescription, toolName } from '@/i18n/labels';
import { t } from '@/i18n';
import { ToolDataDialog } from './components/ToolDataDialog';
import { useProfileStore, type Profile } from '@/store/profileStore';
import { invoke } from '@tauri-apps/api/core';
import { transferWorkspaceToProfile } from '@/core/workspaceIO';
import {
  useWorkspaceStore,
  buildSidebarTree,
  workspaceRole,
  SHARED_VIRTUAL_PARENT_ID,
  type Workspace,
} from '@/store/workspaceStore';
import type { WorkspaceRole } from '@/core/sharing';
import { createToolInstance, removeToolInstance, updateToolConfig } from '@/core/toolInstances';
import { ManageMembersDialog } from '@/ui/ManageMembersDialog';
import { useThemeStore } from '@/store/themeStore';
import { Input } from '@/ui/components/input';
import { Button } from '@/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/ui/components/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/ui/components/dropdown-menu';

// ── Sidebar component ─────────────────────────────────────────────────────────

export type ActiveView = string; // tool id or 'settings'

interface SidebarProps {
  active: ActiveView;
  onNavigate: (id: ActiveView) => void;
}

/**
 * Hook: loads enabled tool ids from the active_tools DB table.
 * Re-loads whenever the profile changes or tools are toggled.
 */
export function useEnabledTools(): { enabledTools: Tool[]; reload: () => void } {
  const [enabledIds, setEnabledIds] = useState<Set<string> | null>(null);
  const activeProfileId = useProfileStore((s) => s.activeProfileId);

  const reload = useCallback(async () => {
    if (!activeProfileId) {
      setEnabledIds(null);
      return;
    }
    try {
      const db = getDB();
      const rows = await db.select<{ tool_id: string; is_enabled: number }[]>(
        `SELECT tool_id, is_enabled FROM active_tools WHERE profile_id = ?`,
        [activeProfileId],
      );

      // If no rows exist in DB yet → all tools enabled (first-run default)
      if (rows.length === 0) {
        setEnabledIds(null); // null = all enabled
        return;
      }

      const enabled = new Set<string>();
      for (const row of rows) {
        if (row.is_enabled) enabled.add(row.tool_id);
      }
      setEnabledIds(enabled);
    } catch {
      setEnabledIds(null); // fallback: all enabled
    }
  }, [activeProfileId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  // Listen for tool toggle events from SettingsView
  useEffect(() => {
    const handler = (): void => {
      void reload();
    };
    eventBus.on('settings:tools-changed', handler);
    return () => {
      eventBus.off('settings:tools-changed', handler);
    };
  }, [reload]);

  const allTools = getAllTools();
  const enabledTools = useMemo(() => {
    return enabledIds === null
      ? allTools
      : allTools.filter((t) => enabledIds.has(t.id));
  }, [allTools, enabledIds]);

  return { enabledTools, reload };
}

// ── Workspace tree item ───────────────────────────────────────────────────────

interface WorkspaceTreeNode extends Workspace {
  children: WorkspaceTreeNode[];
}

/** Collect all descendant workspaces of a parent (for cascade delete). */
function collectDescendants(parentId: string, allWorkspaces: Workspace[]): Workspace[] {
  const children = allWorkspaces.filter((w) => w.parent_id === parentId);
  const result: Workspace[] = [];
  for (const child of children) {
    result.push(...collectDescendants(child.id, allWorkspaces));
    result.push(child);
  }
  return result;
}

function WorkspaceTreeItem({
  node,
  depth,
  activeId,
  onSelect,
  collapsed: sidebarCollapsed,
  onDrop,
  onRename,
  onDelete,
  onTransfer,
  hasOtherProfiles,
  getRole,
  onManageMembers,
  onLeave,
}: {
  node: WorkspaceTreeNode;
  depth: number;
  activeId: string | null;
  onSelect: (id: string) => void;
  collapsed: boolean;
  onDrop?: (dragId: string, targetId: string) => void;
  onRename?: (id: string, currentName: string) => void;
  onDelete?: (id: string, name: string, isFolder: boolean, hasChildren: boolean) => void;
  onTransfer?: (id: string, name: string, mode: 'copy' | 'move') => void;
  hasOtherProfiles?: boolean;
  getRole?: (workspaceId: string) => WorkspaceRole | undefined;
  onManageMembers?: (id: string) => void;
  onLeave?: (id: string, name: string) => void;
}): React.ReactElement {
  const [expanded, setExpanded] = useState(true);
  const [dragOver, setDragOver] = useState(false);
  const isFolder = node.icon === 'folder-group';
  const hasChildren = node.children.length > 0;
  const isSharedVirtual = node.id === SHARED_VIRTUAL_PARENT_ID;
  const role = !isFolder && getRole ? getRole(node.id) : undefined;
  const isShared = role === 'editor' || role === 'viewer' || role === 'removed';

  const handleDragStart = (e: React.DragEvent): void => {
    e.dataTransfer.setData('text/plain', node.id);
    e.dataTransfer.effectAllowed = 'move';
  };

  const handleDragOver = (e: React.DragEvent): void => {
    if (!isFolder) return;
    e.preventDefault();
    e.stopPropagation();
    setDragOver(true);
  };

  const handleDragLeave = (e: React.DragEvent): void => {
    e.preventDefault();
    setDragOver(false);
  };

  const handleDropOnFolder = (e: React.DragEvent): void => {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
    const dragId = e.dataTransfer.getData('text/plain');
    if (dragId && dragId !== node.id && onDrop) {
      onDrop(dragId, node.id);
    }
  };

  return (
    <div className="group/ws relative">
      <button
        draggable
        onDragStart={handleDragStart}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDropOnFolder}
        onClick={() => isFolder ? setExpanded((v) => !v) : onSelect(node.id)}
        className={cn(
          'flex w-full items-center gap-1.5 rounded-md py-1.5 pl-2 pr-6 text-sm transition-colors',
          dragOver && 'ring-2 ring-primary/50 bg-accent',
          !isFolder && activeId === node.id
            ? 'bg-accent text-accent-foreground font-medium'
            : 'text-muted-foreground hover:bg-accent hover:text-accent-foreground',
        )}
        style={{ paddingLeft: sidebarCollapsed ? undefined : `${8 + depth * 16}px` }}
        title={sidebarCollapsed ? node.name : undefined}
      >
        {isFolder && !sidebarCollapsed && (
          <span className="shrink-0">
            <IconChevronDown className={cn('h-3 w-3 transition-transform', !expanded && '-rotate-90')} />
          </span>
        )}
        {isFolder ? (
          <IconFolder className="h-3.5 w-3.5 shrink-0" style={{ color: node.color }} />
        ) : (
          <span
            className="h-3 w-3 shrink-0 rounded-sm"
            style={{ backgroundColor: node.color }}
          />
        )}
        {!sidebarCollapsed && <span className="truncate flex-1 text-left">{node.name}</span>}
        {!sidebarCollapsed && isShared && (
          <span
            className="shrink-0 rounded px-1 text-xs font-medium uppercase tracking-wide bg-muted text-muted-foreground"
            title={role === 'removed' ? t('No longer shared with you') : t('Your role: {{role}}', { role })}
          >
            {role === 'editor' ? 'E' : role === 'viewer' ? 'V' : '!'}
          </span>
        )}
      </button>
      {!sidebarCollapsed && !isSharedVirtual && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              className="absolute right-1 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground hover:bg-accent"
              onClick={(e) => e.stopPropagation()}
              aria-label={t('Actions for {{name}}', { name: node.name })}
              title={t('Actions')}
            >
              <IconMore className="h-3 w-3" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            {!isFolder && role === 'owner' && (
              <DropdownMenuItem onClick={() => onManageMembers?.(node.id)}>
                <IconUsers className="mr-2 h-3.5 w-3.5" />
                {t('Manage members…')}
              </DropdownMenuItem>
            )}
            {!isFolder && isShared && (
              <DropdownMenuItem onClick={() => onManageMembers?.(node.id)}>
                <IconUsers className="mr-2 h-3.5 w-3.5" />
                {t('Members')}
              </DropdownMenuItem>
            )}
            {(role === 'owner' || isShared) && !isFolder && <DropdownMenuSeparator />}
            <DropdownMenuItem onClick={() => onRename?.(node.id, node.name)}>
              <IconEdit className="mr-2 h-3.5 w-3.5" />
              {t('Rename')}
            </DropdownMenuItem>
            {!isFolder && hasOtherProfiles && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => onTransfer?.(node.id, node.name, 'copy')}>
                  <IconCopy className="mr-2 h-3.5 w-3.5" />
                  {t('Copy to profile…')}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => onTransfer?.(node.id, node.name, 'move')}>
                  <IconArrowRight className="mr-2 h-3.5 w-3.5" />
                  {t('Move to profile…')}
                </DropdownMenuItem>
              </>
            )}
            <DropdownMenuSeparator />
            {isShared && role !== 'removed' && (
              <DropdownMenuItem
                className="text-destructive focus:text-destructive"
                onClick={() => onLeave?.(node.id, node.name)}
              >
                <IconLogOut className="mr-2 h-3.5 w-3.5" />
                {t('Leave workspace')}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem
                className="text-destructive focus:text-destructive"
                onClick={() => onDelete?.(node.id, node.name, isFolder, hasChildren)}
              >
                <IconTrash className="mr-2 h-3.5 w-3.5" />
                {isShared ? t('Remove from this device') : t('Delete')}
              </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {isFolder && expanded && !sidebarCollapsed && (
        <div>
          {node.children.map((child) => (
            <WorkspaceTreeItem
              key={child.id}
              node={child as WorkspaceTreeNode}
              depth={depth + 1}
              activeId={activeId}
              onSelect={onSelect}
              collapsed={sidebarCollapsed}
              onDrop={onDrop}
              onRename={onRename}
              onDelete={onDelete}
              onTransfer={onTransfer}
              hasOtherProfiles={hasOtherProfiles}
              getRole={getRole}
              onManageMembers={onManageMembers}
              onLeave={onLeave}
            />
          ))}
        </div>
      )}
    </div>
  );
}

// ── Profile switcher ──────────────────────────────────────────────────────────

function ProfileSwitcher({ collapsed: sidebarCollapsed, onNavigate }: { collapsed: boolean; onNavigate: (id: ActiveView) => void }): React.ReactElement {
  const [open, setOpen] = useState(false);
  const profiles = useProfileStore((s) => s.profiles);
  const activeProfileId = useProfileStore((s) => s.activeProfileId);
  const switchProfile = useProfileStore((s) => s.switchProfile);
  const activeProfile = profiles.find((p) => p.id === activeProfileId);

  return (
    <div className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        className={cn(
          'flex w-full items-center gap-2 rounded-md px-2 py-2 text-sm transition-colors',
          'text-muted-foreground hover:bg-accent hover:text-accent-foreground',
        )}
        title={sidebarCollapsed ? activeProfile?.name ?? t('Profile') : undefined}
      >
        <span
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold text-white"
          style={{ backgroundColor: activeProfile?.color ?? '#6366f1' }}
        >
          {activeProfile?.name?.[0]?.toUpperCase() ?? 'P'}
        </span>
        {!sidebarCollapsed && (
          <>
            <span className="flex-1 truncate text-left font-medium text-foreground">
              {activeProfile?.name ?? t('Profile')}
            </span>
            <IconChevronDown className={cn('h-3.5 w-3.5 transition-transform', open && 'rotate-180')} />
          </>
        )}
      </button>

      {open && !sidebarCollapsed && (
        <div className="absolute bottom-full left-0 z-50 mb-1 w-full rounded-md border border-border bg-popover p-1 shadow-lg">
          {profiles.map((p) => (
            <button
              key={p.id}
              onClick={() => { void switchProfile(p.id); setOpen(false); }}
              className={cn(
                'flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-sm transition-colors',
                p.id === activeProfileId
                  ? 'bg-accent text-accent-foreground'
                  : 'text-popover-foreground hover:bg-accent',
              )}
            >
              <span
                className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-xs font-bold text-white"
                style={{ backgroundColor: p.color ?? '#6366f1' }}
              >
                {p.name[0]?.toUpperCase()}
              </span>
              <span className="truncate">{p.name}</span>
            </button>
          ))}
          {/* Add profile button */}
          <div className="mt-1 border-t border-border pt-1">
            <button
              onClick={() => {
                setOpen(false);
                onNavigate('settings');
                // Small delay then emit to switch to profile tab
                setTimeout(() => eventBus.emit('settings:open-tab', 'profiles'), 50);
              }}
              className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-sm text-muted-foreground hover:bg-accent hover:text-accent-foreground"
            >
              <IconPlus className="h-3.5 w-3.5" />
              <span>{t('Add Profile')}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Theme toggle ──────────────────────────────────────────────────────────────

/** Icon-only theme toggle shown beside settings (hidden when sidebar collapsed). */
function ThemeToggleIcon(): React.ReactElement {
  const theme = useThemeStore((s) => s.theme);
  const setTheme = useThemeStore((s) => s.setTheme);

  const cycle = (): void => {
    const next = theme === 'dark' ? 'light' : theme === 'light' ? 'system' : 'dark';
    setTheme(next);
  };

  const label = theme === 'dark' ? t('Dark') : theme === 'light' ? t('Light') : t('System');

  return (
    <button
      onClick={cycle}
      title={t('Theme: {{label}}', { label })}
      className="shrink-0 rounded-md p-2 text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
    >
      {theme === 'dark' ? (
        <IconMoon className="h-4 w-4" />
      ) : (
        <Sun className="h-4 w-4" />
      )}
    </button>
  );
}

// ── Add Tool Modal ────────────────────────────────────────────────────────────

interface WorkspaceTool {
  id: string;
  tool_id: string;
  name: string;
  sort_order: number;
  config: string; // JSON with { shortcut?: string }
}

function AddToolModal({
  open,
  onClose,
  onToolAdded,
}: {
  open: boolean;
  onClose: () => void;
  onToolAdded: () => void;
}): React.ReactElement | null {
  const [search, setSearch] = useState('');
  const allTools = getAllTools();
  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);

  const filtered = search
    ? allTools.filter(
        (t) =>
          t.name.toLowerCase().includes(search.toLowerCase()) ||
          t.id.toLowerCase().includes(search.toLowerCase()) ||
          (t.manifest?.description ?? '').toLowerCase().includes(search.toLowerCase()),
      )
    : allTools;

  const addTool = async (tool: Tool): Promise<void> => {
    if (!activeWorkspaceId) return;
    try {
      const id = await createToolInstance({
        toolId: tool.id,
        name: toolName(tool.id, tool.name),
        description: tool.manifest?.description,
        shortcut: tool.shortcut,
      });

      eventBus.emit('workspace:tool-added', {
        workspaceId: activeWorkspaceId,
        toolInstanceId: id,
        toolId: tool.id,
      });

      onToolAdded();
      onClose();
    } catch (err) {
      reportError(t('The tool was not added'), err);
    }
  };

  if (!open) return null;

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-md max-h-[70vh] flex flex-col">
        <DialogHeader>
          <DialogTitle>{t('Add Tool to Workspace')}</DialogTitle>
        </DialogHeader>

        <Input
          placeholder={t('Search tools…')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="mb-3"
          autoFocus
        />

        <div className="flex-1 space-y-1.5 overflow-auto">
          {filtered.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">{t('No tools found')}</p>
          ) : (
            filtered.map((tool) => {
              const Icon = tool.icon;
              return (
                <button
                  key={tool.id}
                  onClick={() => void addTool(tool)}
                  className="flex w-full items-center gap-3 rounded-lg border border-border bg-card p-3 text-left transition-colors hover:border-primary/30 hover:bg-accent"
                >
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                    <Icon className="h-4.5 w-4.5" />
                  </div>
                  <div className="flex-1 overflow-hidden">
                    <p className="text-sm font-medium text-foreground">{toolName(tool.id, tool.name)}</p>
                    <p className="text-xs text-muted-foreground">
                      {toolDescription(tool.id, tool.manifest?.description ?? '')}
                    </p>
                  </div>
                  {tool.shortcut && (
                    <kbd className="rounded border border-border bg-muted px-1.5 py-0.5 text-xs font-mono text-muted-foreground">
                      {formatKeys(`Mod+${tool.shortcut}`)}
                    </kbd>
                  )}
                </button>
              );
            })
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── Main Sidebar ──────────────────────────────────────────────────────────────

export function Sidebar({ active, onNavigate }: SidebarProps): React.ReactElement {
  const [collapsed, setCollapsed] = useState(false);
  const arrangement = useSidebar();
  const [showHidden, setShowHidden] = useState(false);
  const { enabledTools } = useEnabledTools();
  const [showAddTool, setShowAddTool] = useState(false);
  const [workspaceTools, setWorkspaceTools] = useState<WorkspaceTool[]>([]);

  // Auto-collapse on narrow windows
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 640px)');
    const handler = (e: MediaQueryListEvent | MediaQueryList): void => {
      if (e.matches) setCollapsed(true);
    };
    handler(mq);
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, []);

  const workspaces = useWorkspaceStore((s) => s.workspaces);
  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const switchWorkspace = useWorkspaceStore((s) => s.switchWorkspace);
  const createWorkspace = useWorkspaceStore((s) => s.createWorkspace);
  const updateWorkspace = useWorkspaceStore((s) => s.updateWorkspace);
  const deleteWorkspace = useWorkspaceStore((s) => s.deleteWorkspace);
  const membership = useWorkspaceStore((s) => s.membership);
  const workspaceViews = useWorkspaceStore((s) => s.workspaceViews);
  const moveSharedWorkspaceToFolder = useWorkspaceStore((s) => s.moveSharedWorkspaceToFolder);

  const profiles = useProfileStore((s) => s.profiles);
  const activeProfileId = useProfileStore((s) => s.activeProfileId);

  const [manageMembersWsId, setManageMembersWsId] = useState<string | null>(null);
  const [leaveTargetWs, setLeaveTargetWs] = useState<{ id: string; name: string } | null>(null);

  const tree = useMemo(
    () => buildSidebarTree(workspaces, membership, workspaceViews),
    [workspaces, membership, workspaceViews],
  );

  /** Viewers and removed members cannot add tools. */
  const viewOnly = membership.some(
    (m) => m.workspace_id === activeWorkspaceId && (m.role === 'viewer' || m.role === 'removed'),
  );

  const enterprise = useProfileStore(
    (s) => s.profiles.find((p) => p.id === s.activeProfileId)?.mode === 'enterprise',
  );

  const getRole = useCallback(
    (id: string): WorkspaceRole | undefined => {
      const role = membership.find((m) => m.workspace_id === id)?.role;
      // Not listed: only on this device, so its creator may share it.
      return role ?? (enterprise ? 'owner' : undefined);
    },
    [membership, enterprise],
  );

  /** Handle drag-and-drop: reparent item to target folder */
  const handleTreeDrop = useCallback(
    (dragId: string, targetFolderId: string) => {
      const dragItem = workspaces.find((w) => w.id === dragId);
      const dragRole = membership.find((m) => m.workspace_id === dragId)?.role;
      const isSharedDrag = dragRole === 'editor' || dragRole === 'viewer';

      // Drop onto the synthetic shared folder — only valid for shared ws.
      if (targetFolderId === SHARED_VIRTUAL_PARENT_ID) {
        if (isSharedDrag) void moveSharedWorkspaceToFolder(dragId, null);
        return;
      }

      const target = workspaces.find((w) => w.id === targetFolderId);
      if (!dragItem || !target) return;
      // Target must be a folder
      if (target.icon !== 'folder-group') return;
      // Cannot drop a folder into itself
      if (dragId === targetFolderId) return;
      // Cannot drop a parent into its own descendant
      const isDescendant = (parentId: string, checkId: string): boolean => {
        const children = workspaces.filter((w) => w.parent_id === parentId);
        for (const child of children) {
          if (child.id === checkId) return true;
          if (isDescendant(child.id, checkId)) return true;
        }
        return false;
      };
      if (isDescendant(dragId, targetFolderId)) return;

      if (isSharedDrag) {
        // Shared workspaces persist their parent override locally only.
        void moveSharedWorkspaceToFolder(dragId, targetFolderId);
      } else {
        void updateWorkspace(dragId, { parent_id: targetFolderId });
      }
    },
    [workspaces, updateWorkspace, membership, moveSharedWorkspaceToFolder],
  );

  /** Handle drop on root area (unparent item) */
  const handleRootDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      const dragId = e.dataTransfer.getData('text/plain');
      if (!dragId) return;
      const item = workspaces.find((w) => w.id === dragId);
      if (!item) return;
      const dragRole = membership.find((m) => m.workspace_id === dragId)?.role;
      const isSharedDrag = dragRole === 'editor' || dragRole === 'viewer';
      if (isSharedDrag) {
        // Snap shared workspace back into the virtual "Shared with me" folder.
        void moveSharedWorkspaceToFolder(dragId, null);
      } else if (item.parent_id !== null) {
        void updateWorkspace(dragId, { parent_id: null });
      }
    },
    [workspaces, updateWorkspace, membership, moveSharedWorkspaceToFolder],
  );

  // ── Load workspace tools from workspace DB ──────────────────────────────

  const loadWorkspaceTools = useCallback(async () => {
    if (!activeWorkspaceId) {
      setWorkspaceTools([]);
      return;
    }
    try {
      const db = getWorkspaceDB();
      const rows = await db.select<WorkspaceTool[]>(
        `SELECT id, tool_id, name, sort_order, config FROM workspace_tools WHERE deleted_at IS NULL ORDER BY sort_order ASC`,
      );
      setWorkspaceTools(rows);
    } catch (err) {
      console.warn('[sidebar] loadWorkspaceTools failed, resetting:', err);
      setWorkspaceTools([]);
    }
  }, [activeWorkspaceId]);

  useEffect(() => {
    void loadWorkspaceTools();
  }, [loadWorkspaceTools]);

  useEffect(() => {
    const handler = (): void => void loadWorkspaceTools();
    eventBus.on('workspace:tool-added', handler);
    eventBus.on('workspace:tool-removed', handler);
    eventBus.on('workspace:switched', handler);
    return () => {
      eventBus.off('workspace:tool-added', handler);
      eventBus.off('workspace:tool-removed', handler);
      eventBus.off('workspace:switched', handler);
    };
  }, [loadWorkspaceTools]);

  // ── Workspace create dialogs ────────────────────────────────────────────

  const [showCreateWs, setShowCreateWs] = useState(false);
  const [showCreateFolder, setShowCreateFolder] = useState(false);
  const [newWsName, setNewWsName] = useState('');
  const [newWsColor, setNewWsColor] = useState('#6366f1');
  const [newWsTemplate, setNewWsTemplate] = useState<{ id: TemplateId; tools: string[] }>({
    id: 'work',
    tools: TEMPLATES[0]!.tools,
  });

  const handleCreateWorkspace = async (): Promise<void> => {
    if (!newWsName.trim()) return;
    await createWorkspace({ name: newWsName.trim(), color: newWsColor, tools: newWsTemplate.tools });
    setNewWsName('');
    setNewWsColor('#6366f1');
    setShowCreateWs(false);
  };

  const handleCreateFolder = async (): Promise<void> => {
    if (!newWsName.trim()) return;
    await createWorkspace({
      name: newWsName.trim(),
      color: newWsColor,
      icon: 'folder-group',
    });
    setNewWsName('');
    setNewWsColor('#6366f1');
    setShowCreateFolder(false);
  };

  // ── Workspace rename / delete ───────────────────────────────────────────

  const [renameWs, setRenameWs] = useState<{ id: string; name: string } | null>(null);
  const [renameInput, setRenameInput] = useState('');
  const [confirmDeleteWs, setConfirmDeleteWs] = useState<{
    id: string; name: string; isFolder: boolean; hasChildren: boolean;
  } | null>(null);

  const handleRenameWorkspace = async (): Promise<void> => {
    if (!renameWs || !renameInput.trim()) return;
    await updateWorkspace(renameWs.id, { name: renameInput.trim() });
    setRenameWs(null);
  };

  const handleDeleteWorkspace = async (): Promise<void> => {
    if (!confirmDeleteWs) return;
    // For folders with children, also soft-delete all descendants
    if (confirmDeleteWs.isFolder && confirmDeleteWs.hasChildren) {
      const descendants = collectDescendants(confirmDeleteWs.id, workspaces);
      for (const d of descendants) {
        await deleteWorkspace(d.id);
      }
    }
    try {
      await deleteWorkspace(confirmDeleteWs.id);
    } catch (err) {
      reportError(t('The workspace was not deleted'), err);
    }
    setConfirmDeleteWs(null);
  };

  // ── Workspace transfer (copy/move to another profile) ───────────────────

  const [transferWs, setTransferWs] = useState<{
    id: string; name: string; mode: 'copy' | 'move';
  } | null>(null);
  const [transferTargetProfileId, setTransferTargetProfileId] = useState<string | null>(null);
  const [transferring, setTransferring] = useState(false);

  const handleTransferWorkspace = async (): Promise<void> => {
    if (!transferWs || !transferTargetProfileId || !activeProfileId) return;
    const workspace = workspaces.find((w) => w.id === transferWs.id);
    if (!workspace) return;
    setTransferring(true);
    try {
      const targetPath = await invoke<string>('get_profile_path', { uuid: transferTargetProfileId });
      await transferWorkspaceToProfile({
        sourceWorkspaceId: transferWs.id,
        workspaceMeta: workspace,
        sourceProfileId: activeProfileId,
        targetProfileId: transferTargetProfileId,
        targetProfilePath: targetPath,
        mode: transferWs.mode,
      });
      setTransferWs(null);
      setTransferTargetProfileId(null);
    } catch (err) {
      reportError(t('The workspace was not transferred'), err);
    } finally {
      setTransferring(false);
    }
  };

  // Navigate via workspace tools (map tool_id → registered tool, then navigate)
  const handleToolNav = (toolId: string): void => {
    onNavigate(toolId);
  };

  // ── Tool actions (3-dot menu) ───────────────────────────────────────────

  const [editShortcutToolId, setEditShortcutToolId] = useState<string | null>(null);
  const [shortcutInput, setShortcutInput] = useState('');
  const [toolDialog, setToolDialog] = useState<{
    mode: 'reset' | 'remove';
    id: string;
    toolId: string;
    name: string;
  } | null>(null);

  /** Deletes or moves the entries of a tool instance, then removes it. */
  const handleRemoveTool = async (toolInstanceId: string, moveTo: string | null): Promise<void> => {
    setToolDialog(null);
    if (!activeWorkspaceId) return;
    try {
      // First the entries: if this fails, the tool stays and nothing is hidden.
      if (moveTo) await moveToolInstanceData(toolInstanceId, moveTo);
      else await deleteToolInstanceData(toolInstanceId);

      await removeToolInstance(toolInstanceId);
      void loadWorkspaceTools();
    } catch (err) {
      reportError(t('The tool was not removed'), err);
    }
  };

  const handleSaveShortcut = async (): Promise<void> => {
    if (!editShortcutToolId) return;
    // Check duplicate shortcut in current workspace
    if (shortcutInput) {
      const duplicate = workspaceTools.find((wt) => {
        if (wt.id === editShortcutToolId) return false;
        try {
          const cfg = JSON.parse(wt.config || '{}');
          return cfg.shortcut === shortcutInput;
        } catch { return false; }
      });
      if (duplicate) {
        eventBus.emit('notification:show', {
          title: t('Shortcut conflict'),
          body: t('{{keys}} is already used by “{{name}}”.', {
            keys: formatKeys(`Mod+${shortcutInput}`),
            name: duplicate.name,
          }),
          type: 'warning',
        });
        return;
      }
    }
    try {
      await updateToolConfig(editShortcutToolId, { shortcut: shortcutInput || undefined });
      setEditShortcutToolId(null);
      setShortcutInput('');
      void loadWorkspaceTools();
    } catch (err) {
      reportError(t('The shortcut was not saved'), err);
    }
  };

  /** Parse workspace tool config JSON to get custom shortcut (default: none) */
  const getToolShortcut = (wt: WorkspaceTool): string | undefined => {
    try {
      const cfg = JSON.parse(wt.config || '{}');
      return cfg.shortcut || undefined;
    } catch {
      return undefined;
    }
  };

  const arranged = arrangeTools(workspaceTools, arrangement);

  const renderTool = (wt: WorkspaceTool): React.ReactElement | null => {
    const tool = getTool(wt.tool_id);
    if (!tool) return null;
    const Icon = tool.icon;
    const shortcut = getToolShortcut(wt);
    const keys = shortcut ? formatKeys(`Mod+${shortcut}`) : '';
    const pinned = arrangement.pinned.includes(wt.id);
    return (
      <div key={wt.id} className="group flex items-center gap-0.5">
        <button
          onClick={() => handleToolNav(wt.id)}
          title={keys ? `${wt.name} (${keys})` : wt.name}
          aria-label={wt.name}
          aria-current={active === wt.id ? 'page' : undefined}
          className={cn(
            'flex min-w-0 flex-1 items-center gap-2.5 rounded-md px-2 py-2 text-sm transition-colors',
            active === wt.id
              ? 'bg-accent text-accent-foreground font-medium'
              : 'text-muted-foreground hover:bg-accent hover:text-accent-foreground',
          )}
        >
          <Icon className="h-4 w-4 shrink-0" />
          {!collapsed && (
            <>
              <span className="flex-1 text-left truncate">{wt.name}</span>
              {pinned && <Pin className="h-3 w-3 shrink-0" aria-label={t('Pinned')} />}
              {keys && (
                <kbd className="rounded border border-border bg-muted px-1 text-xs font-mono text-muted-foreground">
                  {keys}
                </kbd>
              )}
            </>
          )}
        </button>
        {!collapsed && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                className="shrink-0 rounded p-0.5 text-muted-foreground hover:text-foreground hover:bg-accent"
                aria-label={t('Actions for {{name}}', { name: wt.name })}
                title={t('Actions')}
              >
                <IconMore className="h-3.5 w-3.5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              <DropdownMenuItem onClick={() => arrangement.togglePinned(wt.id)}>
                {pinned ? t('Remove from favourites') : t('Pin to favourites')}
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() =>
                  void promptText({
                    title: t('Group'),
                    label: t('Name of the group, or empty for none'),
                    value: arrangement.groups[wt.id] ?? '',
                  }).then((name) => name !== null && arrangement.setGroup(wt.id, name))
                }
              >
                {t('Move to group…')}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => arrangement.toggleHidden(wt.id)}>
                {arrangement.hidden.includes(wt.id) ? t('Show in sidebar') : t('Hide from sidebar')}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onClick={() => {
                  setEditShortcutToolId(wt.id);
                  setShortcutInput(shortcut ?? '');
                }}
              >
                <IconEdit className="mr-2 h-3.5 w-3.5" />
                {t('Edit shortcut')}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onClick={() => setToolDialog({ mode: 'remove', id: wt.id, toolId: wt.tool_id, name: wt.name })}
              >
                <IconPlus className="mr-2 h-3.5 w-3.5 rotate-45" />
                {t('Remove tool')}
              </DropdownMenuItem>
              <DropdownMenuItem
                className="text-destructive focus:text-destructive"
                onClick={() => setToolDialog({ mode: 'reset', id: wt.id, toolId: wt.tool_id, name: wt.name })}
              >
                <IconTrash className="mr-2 h-3.5 w-3.5" />
                {t('Reset data')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    );
  };

  const section = (title: string): React.ReactElement | null =>
    collapsed ? null : (
      <p className="px-2 pt-2 text-xs font-medium text-muted-foreground">{title}</p>
    );

  return (
    <aside
      className={cn(
        'relative flex shrink-0 flex-col border-r border-border bg-card',
        collapsed && 'w-14',
      )}
      style={collapsed ? undefined : { width: arrangement.width }}
    >
      {!collapsed && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={t('Sidebar width')}
          aria-valuenow={arrangement.width}
          aria-valuemin={MIN_SIDEBAR_WIDTH}
          aria-valuemax={MAX_SIDEBAR_WIDTH}
          tabIndex={0}
          className="absolute inset-y-0 right-0 z-10 w-1 cursor-col-resize hover:bg-primary/40 focus-visible:bg-primary"
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId)) arrangement.setWidth(e.clientX);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft') arrangement.setWidth(arrangement.width - 16);
            if (e.key === 'ArrowRight') arrangement.setWidth(arrangement.width + 16);
          }}
        />
      )}
      {/* Logo / app name */}
      <div className="flex h-14 items-center gap-2.5 border-b border-border px-3">
        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-primary">
          <span className="text-xs font-bold text-primary-foreground">S</span>
        </div>
        {!collapsed && (
          <span className="truncate text-sm font-semibold tracking-tight text-foreground">
            SyncroLWS
          </span>
        )}
      </div>

      {/* Start page and search shortcut */}
      <div className="px-2 pt-3 pb-1">
        <button
          onClick={() => onNavigate('today')}
          title={t('Today')}
          className={cn(
            'flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-sm',
            'transition-colors hover:bg-accent hover:text-accent-foreground',
            active === 'today' ? 'bg-accent text-accent-foreground' : 'text-muted-foreground',
          )}
        >
          <Sun className="h-4 w-4 shrink-0" />
          {!collapsed && <span className="flex-1 text-left">{t('Today')}</span>}
        </button>
        <button
          onClick={() => eventBus.emit('nav:open-command-palette', undefined)}
          title={t('Search (Ctrl+K)')}
          className={cn(
            'flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-sm text-muted-foreground',
            'transition-colors hover:bg-accent hover:text-accent-foreground',
          )}
        >
          <IconSearch className="h-4 w-4 shrink-0" />
          {!collapsed && (
            <>
              <span className="flex-1 text-left">{t('Search')}</span>
              <kbd className="rounded border border-border bg-muted px-1 text-xs font-mono text-muted-foreground">
                {keysOf('palette')}
              </kbd>
            </>
          )}
        </button>
      </div>

      {/* ── Workspace navigator ──────────────────────────────────────────── */}
      <div className="flex flex-col px-2 pt-2 min-h-0 flex-shrink-0" style={{ maxHeight: '40%' }}>
        <div className="flex items-center justify-between px-2 pb-1">
          {!collapsed && (
            <span className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
              {t('Workspaces')}
            </span>
          )}
          <div className="flex items-center gap-0.5">
            {!collapsed && (
              <button
                onClick={() => { setNewWsName(''); setShowCreateFolder(true); }}
                title={t('New folder')}
                className="rounded p-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
              >
                <IconFolderPlus className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              onClick={() => { setNewWsName(''); setShowCreateWs(true); }}
              title={t('New workspace')}
              className="rounded p-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
            >
              <IconPlus className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
        <div
          className="flex-1 min-h-0 overflow-y-auto"
          onDragOver={(e) => { e.preventDefault(); }}
          onDrop={handleRootDrop}
        >
          {tree.map((node) => (
            <WorkspaceTreeItem
              key={node.id}
              node={node as WorkspaceTreeNode}
              depth={0}
              activeId={activeWorkspaceId}
              onSelect={(id) => void switchWorkspace(id)}
              collapsed={collapsed}
              onDrop={handleTreeDrop}
              onRename={(id, name) => { setRenameInput(name); setRenameWs({ id, name }); }}
              onDelete={(id, name, isFolder, hasChildren) =>
                setConfirmDeleteWs({ id, name, isFolder, hasChildren })
              }
              onTransfer={(id, name, mode) => {
                const firstOther = profiles.find((p) => p.id !== activeProfileId);
                setTransferTargetProfileId(firstOther?.id ?? null);
                setTransferWs({ id, name, mode });
              }}
              hasOtherProfiles={profiles.length > 1}
              getRole={getRole}
              onManageMembers={(id) => setManageMembersWsId(id)}
              onLeave={(id, name) => setLeaveTargetWs({ id, name })}
            />
          ))}
        </div>
      </div>

      {/* Divider */}
      <div className="mx-3 my-2 border-t border-border" />

      {/* Module nav — workspace tools or enabled tools */}
      <nav className="flex flex-1 flex-col gap-0.5 px-2 overflow-y-auto">
        {activeWorkspaceId && workspaceTools.length > 0 ? (
          <>
            {arranged.pinned.length > 0 && section(t('Favourites'))}
            {arranged.pinned.map(renderTool)}
            {arranged.groups.map((group) => (
              <React.Fragment key={group.name}>
                {section(group.name)}
                {group.items.map(renderTool)}
              </React.Fragment>
            ))}
            {arranged.pinned.length + arranged.groups.length > 0 && arranged.rest.length > 0 && section(t('Tools'))}
            {arranged.rest.map(renderTool)}
            {arranged.hidden.length > 0 && !collapsed && (
              <>
                <button
                  onClick={() => setShowHidden((v) => !v)}
                  aria-expanded={showHidden}
                  className="px-2 pt-2 text-left text-xs text-muted-foreground hover:text-foreground"
                >
                  {t('Hidden ({{count}})', { count: arranged.hidden.length })}
                </button>
                {showHidden && arranged.hidden.map(renderTool)}
              </>
            )}
            {/* Add tool button */}
            {!viewOnly && <button
              onClick={() => setShowAddTool(true)}
              className="flex items-center gap-2.5 rounded-md px-2 py-2 text-sm text-muted-foreground/60 transition-colors hover:bg-accent hover:text-accent-foreground"
            >
              <IconPlus className="h-4 w-4 shrink-0" />
              {!collapsed && <span className="flex-1 text-left">{t('Add Tool')}</span>}
            </button>}
          </>
        ) : activeWorkspaceId ? (
          /* Empty workspace — show prominent add tool */
          <div className={cn('flex flex-col items-center gap-2 py-4', collapsed && 'py-2')}>
            {!collapsed && (
              <p className="text-xs text-muted-foreground text-center">
                {t('No tools added yet')}
              </p>
            )}
            {!viewOnly && <button
              onClick={() => setShowAddTool(true)}
              className={cn(
                'flex items-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition-colors',
                'border border-dashed border-border text-muted-foreground hover:border-primary hover:text-foreground hover:bg-accent',
              )}
            >
              <IconPlus className="h-4 w-4" />
              {!collapsed && <span>{t('Add Tool')}</span>}
            </button>}
          </div>
        ) : (
          /* No workspace selected — show all enabled tools */
          enabledTools.map((tool) => {
            const Icon = tool.icon;
            return (
              <button
                key={tool.id}
                onClick={() => onNavigate(tool.id)}
                title={collapsed ? `${toolName(tool.id, tool.name)}${tool.shortcut ? ` (${formatKeys(`Mod+${tool.shortcut}`)})` : ''}` : undefined}
                className={cn(
                  'flex items-center gap-2.5 rounded-md px-2 py-2 text-sm transition-colors',
                  active === tool.id
                    ? 'bg-accent text-accent-foreground font-medium'
                    : 'text-muted-foreground hover:bg-accent hover:text-accent-foreground',
                )}
              >
                <Icon className="h-4 w-4 shrink-0" />
                {!collapsed && (
                  <>
                    <span className="flex-1 text-left">{toolName(tool.id, tool.name)}</span>
                    {tool.shortcut && (
                      <kbd className="rounded border border-border bg-muted px-1 text-xs font-mono text-muted-foreground">
                        ^{tool.shortcut}
                      </kbd>
                    )}
                  </>
                )}
              </button>
            );
          })
        )}
      </nav>

      {/* Profile switcher + Settings/Theme + Collapse */}
      <div className="border-t border-border p-2 space-y-0.5">
        <ProfileSwitcher collapsed={collapsed} onNavigate={onNavigate} />
        <button
          onClick={() => onNavigate('search')}
          title={collapsed ? t('Search & Tags') : undefined}
          className={cn(
            'flex w-full items-center gap-2.5 rounded-md px-2 py-2 text-sm transition-colors',
            active === 'search'
              ? 'bg-accent text-accent-foreground font-medium'
              : 'text-muted-foreground hover:bg-accent hover:text-accent-foreground',
          )}
        >
          <IconSearch className="h-4 w-4 shrink-0" />
          {!collapsed && <span className="flex-1 text-left">{t('Search & Tags')}</span>}
        </button>
        <button
          onClick={() => onNavigate('trash')}
          title={t('Trash')}
          className={cn(
            'flex w-full items-center gap-2.5 rounded-md px-2 py-2 text-sm transition-colors',
            active === 'trash'
              ? 'bg-accent text-accent-foreground font-medium'
              : 'text-muted-foreground hover:bg-accent hover:text-accent-foreground',
          )}
        >
          <IconTrash className="h-4 w-4 shrink-0" />
          {!collapsed && <span className="flex-1 text-left">{t('Trash')}</span>}
        </button>
        <div className="flex w-full items-center gap-0.5">
          <button
            onClick={() => onNavigate('settings')}
            title={collapsed ? t('Settings') : undefined}
            className={cn(
              'flex flex-1 items-center gap-2.5 rounded-md px-2 py-2 text-sm transition-colors',
              active === 'settings'
                ? 'bg-accent text-accent-foreground font-medium'
                : 'text-muted-foreground hover:bg-accent hover:text-accent-foreground',
            )}
          >
            <IconSettings className="h-4 w-4 shrink-0" />
            {!collapsed && <span className="flex-1 text-left">{t('Settings')}</span>}
          </button>
          {!collapsed && <ThemeToggleIcon />}
        </div>
        <button
          onClick={() => setCollapsed((c) => !c)}
          title={collapsed ? t('Expand sidebar') : t('Collapse sidebar')}
          className="flex w-full items-center justify-center rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
        >
          <ChevronLeft className={cn('h-4 w-4 transition-transform', collapsed && 'rotate-180')} />
        </button>
      </div>

      {/* ── Add Tool Modal ─────────────────────────────────────────────── */}
      <AddToolModal
        open={showAddTool}
        onClose={() => setShowAddTool(false)}
        onToolAdded={() => void loadWorkspaceTools()}
      />

      {/* ── Create Workspace Dialog ────────────────────────────────────── */}
      <Dialog open={showCreateWs} onOpenChange={setShowCreateWs}>
        <DialogContent className="max-w-xs">
          <DialogHeader>
            <DialogTitle>{t('New Workspace')}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 mt-2">
            <Input
              placeholder={t('Workspace name')}
              value={newWsName}
              onChange={(e) => setNewWsName(e.target.value)}
              autoFocus
              onKeyDown={(e) => e.key === 'Enter' && void handleCreateWorkspace()}
            />
            <div className="flex items-center gap-2">
              <label className="text-xs text-muted-foreground">{t('Color')}</label>
              <input
                type="color"
                value={newWsColor}
                onChange={(e) => setNewWsColor(e.target.value)}
                className="h-7 w-7 cursor-pointer rounded border border-border"
              />
            </div>
            <TemplatePicker
              template={newWsTemplate.id}
              tools={newWsTemplate.tools}
              onChange={(id, tools) => setNewWsTemplate({ id, tools })}
            />
            <Button onClick={() => void handleCreateWorkspace()} className="w-full" disabled={!newWsName.trim()}>
              {t('Create')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── Create Folder Dialog ───────────────────────────────────────── */}
      <Dialog open={showCreateFolder} onOpenChange={setShowCreateFolder}>
        <DialogContent className="max-w-xs">
          <DialogHeader>
            <DialogTitle>{t('New Folder')}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 mt-2">
            <Input
              placeholder={t('Folder name')}
              value={newWsName}
              onChange={(e) => setNewWsName(e.target.value)}
              autoFocus
              onKeyDown={(e) => e.key === 'Enter' && void handleCreateFolder()}
            />
            <div className="flex items-center gap-2">
              <label className="text-xs text-muted-foreground">{t('Color')}</label>
              <input
                type="color"
                value={newWsColor}
                onChange={(e) => setNewWsColor(e.target.value)}
                className="h-7 w-7 cursor-pointer rounded border border-border"
              />
            </div>
            <Button onClick={() => void handleCreateFolder()} className="w-full" disabled={!newWsName.trim()}>
              {t('Create Folder')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── Edit Shortcut Dialog ───────────────────────────────────────── */}
      <Dialog open={editShortcutToolId !== null} onOpenChange={(v) => !v && setEditShortcutToolId(null)}>
        <DialogContent className="max-w-xs">
          <DialogHeader>
            <DialogTitle>{t('Edit Shortcut')}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 mt-2">
            <p className="text-sm text-muted-foreground">
              {t('Enter a number (0–9) for the Ctrl+number shortcut, or leave empty to remove.')}
            </p>
            <Input
              placeholder="e.g. 1"
              value={shortcutInput}
              onChange={(e) => {
                const v = e.target.value.replace(/[^0-9]/g, '').slice(0, 1);
                setShortcutInput(v);
              }}
              autoFocus
              onKeyDown={(e) => e.key === 'Enter' && void handleSaveShortcut()}
              maxLength={1}
            />
            <div className="flex gap-2">
              <Button onClick={() => void handleSaveShortcut()} className="flex-1">
                {t('Save')}
              </Button>
              <Button
                variant="outline"
                onClick={() => {
                  setShortcutInput('');
                  void handleSaveShortcut();
                }}
                className="flex-1"
                disabled={!shortcutInput}
              >
                {t('Clear')}
              </Button>
              <Button variant="ghost" onClick={() => setEditShortcutToolId(null)} className="flex-1">
                {t('Cancel')}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── Reset / Remove Tool Dialog ─────────────────────────────────── */}
      {toolDialog && (
        <ToolDataDialog
          key={toolDialog.id}
          mode={toolDialog.mode}
          tool={toolDialog}
          targets={workspaceTools.filter(
            (wt) => wt.tool_id === toolDialog.toolId && wt.id !== toolDialog.id,
          )}
          onConfirm={(moveTo) => void handleRemoveTool(toolDialog.id, moveTo)}
          onCancel={() => setToolDialog(null)}
        />
      )}

      {/* ── Workspace Rename Dialog ────────────────────────────────────── */}
      <Dialog open={renameWs !== null} onOpenChange={(v) => !v && setRenameWs(null)}>
        <DialogContent className="max-w-xs">
          <DialogHeader>
            <DialogTitle>{t('Rename {{name}}', { name: renameWs?.name })}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 mt-2">
            <Input
              value={renameInput}
              onChange={(e) => setRenameInput(e.target.value)}
              placeholder={t('New name')}
              autoFocus
              onKeyDown={(e) => e.key === 'Enter' && void handleRenameWorkspace()}
            />
            <div className="flex gap-2">
              <Button onClick={() => void handleRenameWorkspace()} className="flex-1">
                {t('Rename')}
              </Button>
              <Button variant="outline" onClick={() => setRenameWs(null)} className="flex-1">
                {t('Cancel')}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── Workspace Delete Confirmation Dialog ───────────────────────── */}
      <Dialog open={confirmDeleteWs !== null} onOpenChange={(v) => !v && setConfirmDeleteWs(null)}>
        <DialogContent className="max-w-xs">
          <DialogHeader>
            <DialogTitle>{t('Delete')}{' '}{confirmDeleteWs?.isFolder ? t('Folder') : t('Workspace')}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 mt-2">
            <p className="text-sm text-muted-foreground">
              {confirmDeleteWs?.isFolder && confirmDeleteWs.hasChildren ? (
                <>{t('This will delete the folder')}{' '}<strong>{confirmDeleteWs.name}</strong>{' '}{t('and all workspaces inside it. This action cannot be undone.')}</>
              ) : (
                <>{t('Are you sure you want to delete')}{' '}<strong>{confirmDeleteWs?.name}</strong>{t('? Its data is removed; a workspace you shared is also removed for its members. This action cannot be undone.')}</>
              )}
            </p>
            <div className="flex gap-2">
              <Button
                variant="destructive"
                onClick={() => void handleDeleteWorkspace()}
                className="flex-1"
              >
                {t('Delete')}
              </Button>
              <Button variant="outline" onClick={() => setConfirmDeleteWs(null)} className="flex-1">
                {t('Cancel')}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── Workspace Transfer Dialog ────────────────────────────────────────── */}
      <Dialog open={transferWs !== null} onOpenChange={(v) => !v && setTransferWs(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>
              {transferWs?.mode === 'copy' ? t('Copy') : t('Move')}{' '}{t('workspace to profile')}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3 mt-2">
            <p className="text-sm text-muted-foreground">
              {t('Select the destination profile for')}{' '}<strong>{transferWs?.name}</strong>.
              {transferWs?.mode === 'move' && t(' The workspace will be removed from the current profile.')}
            </p>
            <div className="space-y-1 max-h-48 overflow-y-auto">
              {profiles
                .filter((p) => p.id !== activeProfileId)
                .map((p) => (
                  <button
                    key={p.id}
                    onClick={() => setTransferTargetProfileId(p.id)}
                    className={cn(
                      'flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-sm transition-colors',
                      transferTargetProfileId === p.id
                        ? 'bg-accent text-accent-foreground ring-1 ring-primary/40'
                        : 'text-muted-foreground hover:bg-accent hover:text-accent-foreground',
                    )}
                  >
                    <span
                      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold text-white"
                      style={{ backgroundColor: p.color ?? '#6366f1' }}
                    >
                      {p.name[0]?.toUpperCase()}
                    </span>
                    <span className="truncate">{p.name}</span>
                    {transferTargetProfileId === p.id && (
                      <span className="ml-auto text-primary">✓</span>
                    )}
                  </button>
                ))}
            </div>
            <div className="flex gap-2">
              <Button
                onClick={() => void handleTransferWorkspace()}
                disabled={!transferTargetProfileId || transferring}
                className="flex-1"
              >
                {transferring ? t('Working…') : transferWs?.mode === 'copy' ? t('Copy') : t('Move')}
              </Button>
              <Button variant="outline" onClick={() => setTransferWs(null)} className="flex-1">
                {t('Cancel')}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Phase U — manage members dialog */}
      <ManageMembersDialog
        open={!!manageMembersWsId}
        workspaceId={manageMembersWsId}
        onClose={() => setManageMembersWsId(null)}
      />

      {/* Phase U — leave workspace confirm */}
      <Dialog open={!!leaveTargetWs} onOpenChange={(v) => { if (!v) setLeaveTargetWs(null); }}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{t('Leave workspace?')}</DialogTitle>
          </DialogHeader>
          <p className="mt-2 text-sm text-muted-foreground">
            {t('You will lose access to')}{' '}<strong>{leaveTargetWs?.name}</strong>{' '}{t('until the owner re-invites you.')}
          </p>
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="outline" onClick={() => setLeaveTargetWs(null)}>{t('Cancel')}</Button>
            <Button
              variant="destructive"
              onClick={async () => {
                if (!leaveTargetWs) return;
                await run(
                  async () => {
                    const { leaveWorkspace } = await import('@/core/sharing');
                    await leaveWorkspace(leaveTargetWs.id);
                    await useWorkspaceStore.getState().reconcileShares();
                  },
                  { error: t('The workspace was not left') },
                );
                setLeaveTargetWs(null);
              }}
            >
              {t('Leave')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </aside>
  );
}
