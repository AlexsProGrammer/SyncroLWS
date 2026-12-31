import * as React from 'react';
import { useWorkspaceStore } from '@/store/workspaceStore';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from './sheet';
import { Tabs, TabsList, TabsTrigger, TabsContent } from './tabs';
import { Input } from './input';
import { Button } from './button';
import { Badge } from './badge';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from './dropdown-menu';
import { ProjectPicker } from './ProjectPicker';
import { ActionItems } from './ActionItems';
import { AddAspectDialog } from './AddAspectDialog';
import { LinkedItemsPanel } from './LinkedItemsPanel';
import { AttachmentsPanel } from './AttachmentsPanel';
import { RichTextEditor } from './RichTextEditor';
import { useDraft } from '@/ui/hooks/useDraft';
import {
  getEntity,
  updateCore,
  updateAspect,
  removeAspect,
  softDeleteEntity,
  getEntitySyncState,
  type EntitySyncState,
} from '@/core/entityStore';
import { getAspectPlugin, getAllAspectPlugins } from '@/registry/ToolRegistry';
import { eventBus } from '@/core/events';
import type { EntityAspect, EntityCore, HybridEntity } from '@syncrohws/shared-types';

// ── Props ────────────────────────────────────────────────────────────────────

export interface EntityDetailSheetProps {
  /** Entity id to load and edit. Sheet auto-loads on open. */
  entityId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Optional initial tab — `general` or an aspect type. */
  initialTab?: string;
}

// ── Color palette ────────────────────────────────────────────────────────────

const COLOR_SWATCHES: readonly string[] = [
  '#ef4444', // red
  '#f97316', // orange
  '#eab308', // yellow
  '#22c55e', // green
  '#14b8a6', // teal
  '#3b82f6', // blue
  '#6366f1', // indigo
  '#a855f7', // purple
  '#ec4899', // pink
  '#64748b', // slate
];

// ── Component ────────────────────────────────────────────────────────────────

/**
 * Universal tabbed editor for any base entity.
 *
 *  - Header: title, color, description, tags — all bind to `EntityCore` and
 *    persist via `updateCore`.
 *  - Tab strip: **General** + one tab per attached aspect, plus a "+ Add"
 *    dropdown for aspects not yet present.
 *  - Each aspect tab renders the plugin's `editorComponent` and forwards
 *    changes through `updateAspect` (which deep-merges + revalidates).
 */
export function EntityDetailSheet({
  entityId,
  open,
  onOpenChange,
  initialTab,
}: EntityDetailSheetProps): React.ReactElement | null {
  const viewOnly = useWorkspaceStore((w) =>
    w.membership.some(
      (m) => m.workspace_id === w.activeWorkspaceId && (m.role === 'viewer' || m.role === 'removed'),
    ),
  );

  const [hybrid, setHybrid] = React.useState<HybridEntity | null>(null);
  const [activeTab, setActiveTab] = React.useState<string>(initialTab ?? 'general');
  const [addOpen, setAddOpen] = React.useState(false);
  const [addInitialType, setAddInitialType] = React.useState<string | undefined>();
  const [tagInput, setTagInput] = React.useState('');
  const [syncState, setSyncState] = React.useState<EntitySyncState>('synced');

  /** Only the newest read may update the view; an older one that resolves late
   *  would bring back an outdated text. */
  const loadSeq = React.useRef(0);
  const load = React.useCallback(async (id: string): Promise<HybridEntity | null | undefined> => {
    const seq = ++loadSeq.current;
    const h = await getEntity(id);
    return seq === loadSeq.current ? h : undefined;
  }, []);

  // Load entity when opened
  React.useEffect(() => {
    if (!open || !entityId) {
      setHybrid(null);
      return;
    }
    setActiveTab(initialTab ?? 'general');
    void load(entityId).then((h) => {
      if (h !== undefined) setHybrid(h);
    });
  }, [open, entityId, initialTab, load]);

  // Keep in sync with bus events for this entity
  React.useEffect(() => {
    if (!entityId) return;
    const reload = (): void => {
      void load(entityId).then((h) => {
        if (h) setHybrid(h);
      });
      void getEntitySyncState(entityId).then(setSyncState);
    };
    eventBus.on('aspect:added', reload);
    eventBus.on('aspect:updated', reload);
    eventBus.on('aspect:removed', reload);
    eventBus.on('core:updated', reload);
    // Phase J: reflect post-sync state in the badge (clears "dirty" once
    // the engine has pushed our changes).
    eventBus.on('sync:complete', reload);
    eventBus.on('sync:applied', reload);
    return () => {
      eventBus.off('aspect:added', reload);
      eventBus.off('aspect:updated', reload);
      eventBus.off('aspect:removed', reload);
      eventBus.off('core:updated', reload);
      eventBus.off('sync:complete', reload);
      eventBus.off('sync:applied', reload);
    };
  }, [entityId, load]);

  // Initial sync-state fetch when the sheet opens.
  React.useEffect(() => {
    if (!open || !entityId) return;
    void getEntitySyncState(entityId).then(setSyncState);
  }, [open, entityId]);

  if (!open || !entityId) return null;

  // Right after a switch, `hybrid` still holds the previous entity.
  const current = hybrid?.core.id === entityId ? hybrid : null;
  const core = current?.core;
  const aspects = current?.aspects ?? [];
  const presentTypes: string[] = aspects.map((a) => a.aspect_type);

  // ── Handlers ───────────────────────────────────────────────────────────────

  // Takes the id, so a late save cannot reach the entity shown by then.
  function patchCore(id: string, patch: Partial<EntityCore>): void {
    setHybrid((h) => (h?.core.id === id ? { ...h, core: { ...h.core, ...patch } } : h));
    void updateCore(id, patch);
  }

  function patchAspect(aspect: EntityAspect, dataPatch: Record<string, unknown>): void {
    setHybrid((h) =>
      h
        ? {
            ...h,
            aspects: h.aspects.map((a) =>
              a.id === aspect.id ? { ...a, data: { ...a.data, ...dataPatch } } : a,
            ),
          }
        : h,
    );
    void updateAspect(aspect.id, { data: dataPatch });
  }

  async function handleRemoveAspect(aspect: EntityAspect): Promise<void> {
    const confirmed = window.confirm(
      `Remove ${aspect.aspect_type} from this entity? Other aspects are kept.`,
    );
    if (!confirmed) return;
    await removeAspect(aspect.id);
    setActiveTab('general');
  }

  async function handleDeleteEntity(): Promise<void> {
    if (!core) return;
    if (presentTypes.includes('project')) {
      eventBus.emit('project:confirm-delete', { id: core.id });
      onOpenChange(false);
      return;
    }
    const confirmed = window.confirm('Delete this entity everywhere? This cannot be undone.');
    if (!confirmed) return;
    await softDeleteEntity(core.id);
    onOpenChange(false);
  }

  function addTag(): void {
    if (!core) return;
    const t = tagInput.trim();
    if (!t || core.tags.includes(t)) return;
    patchCore(core.id, { tags: [...core.tags, t] });
    setTagInput('');
  }

  function removeTag(tag: string): void {
    if (!core) return;
    patchCore(core.id, { tags: core.tags.filter((t) => t !== tag) });
  }

  // ── Render ─────────────────────────────────────────────────────────────────

  const missingAspectPlugins = (() => {
    return getAllAspectPlugins().filter((p) => !presentTypes.includes(p.type));
  })();

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent side="right" className="flex w-full max-w-xl flex-col gap-0 sm:max-w-xl">
          <SheetHeader className="border-b border-border pb-3">
            <div className="flex items-start gap-3">
              {/* Color swatch button */}
              <ColorPicker
                value={core?.color ?? '#6366f1'}
                onChange={(c) => core && patchCore(core.id, { color: c })}
              />
              <div className="flex-1 space-y-2">
                <TitleInput
                  key={entityId}
                  value={core?.title ?? ''}
                  disabled={!core}
                  onSave={(title) => core && patchCore(core.id, { title })}
                />
                <SheetTitle className="sr-only">{core?.title ?? 'Entity'}</SheetTitle>
              </div>
              <SyncBadge state={syncState} />
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="sm">⋯</Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <ActionItems entityId={entityId} item={DropdownMenuItem} />
                  <DropdownMenuItem onSelect={handleDeleteEntity} className="text-destructive">
                    Delete entity
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>

            {current && !presentTypes.includes('project') && <ProjectPicker entityId={entityId} />}

            {/* Tags */}
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              {core?.tags.map((tag) => (
                <Badge
                  key={tag}
                  variant="secondary"
                  className="cursor-pointer"
                  onClick={() => removeTag(tag)}
                  title="Click to remove"
                >
                  #{tag} ×
                </Badge>
              ))}
              <Input
                value={tagInput}
                onChange={(e) => setTagInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addTag();
                  }
                }}
                placeholder="add tag…"
                className="h-7 w-32 border-0 px-1 text-xs focus-visible:ring-0"
              />
            </div>
          </SheetHeader>

          <Tabs value={activeTab} onValueChange={setActiveTab} className="flex flex-1 flex-col overflow-hidden">
            <TabsList className="m-3 mb-0 justify-start overflow-x-auto">
              <TabsTrigger value="general">General</TabsTrigger>
              {aspects.map((a) => {
                const plugin = getAspectPlugin(a.aspect_type);
                return (
                  <TabsTrigger key={a.id} value={a.aspect_type} className="gap-1.5">
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: core?.color ?? '#6366f1' }}
                    />
                    {plugin?.label ?? a.aspect_type}
                  </TabsTrigger>
                );
              })}
              {missingAspectPlugins.length > 0 && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="sm" className="ml-1 h-7 px-2 text-xs">
                      + Add
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start">
                    {missingAspectPlugins.map((p) => (
                      <DropdownMenuItem
                        key={p.type}
                        onSelect={() => {
                          setAddInitialType(p.type);
                          setAddOpen(true);
                        }}
                      >
                        <p.icon className="mr-2 h-4 w-4" />
                        {p.label}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </TabsList>

            {/* General tab */}
            <TabsContent value="general" className="flex-1 overflow-hidden px-4 py-3 data-[state=active]:flex data-[state=active]:flex-col">
              <div className="flex flex-1 min-h-0 flex-col gap-4">
                {missingAspectPlugins.length > 0 && (
                  <div>
                    <label className="text-xs font-medium text-muted-foreground">
                      Quick promote
                    </label>
                    <div className="mt-1 flex flex-wrap gap-1.5">
                      {missingAspectPlugins.map((p) => {
                        const Icon = p.icon;
                        return (
                          <Button
                            key={p.type}
                            variant="outline"
                            size="sm"
                            className="h-7 gap-1.5 text-xs"
                            onClick={() => {
                              setAddInitialType(p.type);
                              setAddOpen(true);
                            }}
                          >
                            <Icon className="h-3.5 w-3.5" />
                            {labelForQuickAction(p.type, p.label)}
                          </Button>
                        );
                      })}
                    </div>
                  </div>
                )}
                <div className="flex min-h-0 flex-1 flex-col">
                  <label className="text-xs font-medium text-muted-foreground">Description</label>
                  <div className="mt-1 flex min-h-0 flex-1 flex-col overflow-hidden rounded-md border border-input bg-transparent">
                    {core && (
                      <RichTextEditor
                        key={core.id}
                        contentJson={core.description_json}
                        contentMd={core.description}
                        readOnly={viewOnly}
                        placeholder="Describe this entity…"
                        minHeight={120}
                        autosaveMs={600}
                        showToolbar
                        features={{
                          wikiLinks: false,
                          tagHighlight: false,
                          taskList: true,
                          typography: true,
                          highlight: true,
                          link: true,
                        }}
                        className="flex-1 overflow-y-auto"
                        onChange={({ content_md, content_json }) => {
                          patchCore(core.id, {
                            description: content_md,
                            description_json: content_json,
                          });
                        }}
                      />
                    )}
                  </div>
                </div>
                <div>
                  <label className="text-xs font-medium text-muted-foreground">Aspects</label>
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {aspects.length === 0 && (
                      <span className="text-xs text-muted-foreground">
                        This entity has no aspects yet. Use “+ Add” above.
                      </span>
                    )}
                    {aspects.map((a) => {
                      const plugin = getAspectPlugin(a.aspect_type);
                      return (
                        <Badge key={a.id} variant="outline" className="gap-1">
                          {plugin?.label ?? a.aspect_type}
                        </Badge>
                      );
                    })}
                  </div>
                </div>
                <div>
                  <label className="text-xs font-medium text-muted-foreground">Linked items</label>
                  <div className="mt-1">
                    <LinkedItemsPanel entityId={entityId} />
                  </div>
                </div>
                <div>
                  <label className="text-xs font-medium text-muted-foreground">Attachments</label>
                  <div className="mt-1">
                    <AttachmentsPanel entityId={entityId} />
                  </div>
                </div>
              </div>
            </TabsContent>

            {/* Aspect tabs */}
            {aspects.map((a) => {
              const plugin = getAspectPlugin(a.aspect_type);
              return (
                <TabsContent
                  key={a.id}
                  value={a.aspect_type}
                  className="flex-1 overflow-y-auto px-4 py-3"
                >
                  <fieldset disabled={viewOnly} className="contents">
                  {plugin && core ? (
                    <React.Suspense fallback={<p className="text-sm text-muted-foreground">Loading…</p>}>
                      <plugin.editorComponent
                        core={core}
                        aspect={a}
                        onChange={(data) => patchAspect(a, data)}
                        onRemove={() => void handleRemoveAspect(a)}
                      />
                    </React.Suspense>
                  ) : (
                    <div className="text-sm text-muted-foreground">
                      No editor registered for aspect type “{a.aspect_type}”.
                    </div>
                  )}
                  </fieldset>
                </TabsContent>
              );
            })}
          </Tabs>
        </SheetContent>
      </Sheet>

      <AddAspectDialog
        open={addOpen}
        onOpenChange={(o) => {
          setAddOpen(o);
          if (!o) setAddInitialType(undefined);
        }}
        entityId={entityId}
        existingTypes={presentTypes}
        initialType={addInitialType}
      />
    </>
  );
}

// ── Title ────────────────────────────────────────────────────────────────────

function TitleInput({
  value,
  disabled,
  onSave,
}: {
  value: string;
  disabled: boolean;
  onSave: (title: string) => void;
}): React.ReactElement {
  const draft = useDraft(value, onSave);
  return (
    <Input
      value={draft.value}
      disabled={disabled}
      onChange={(e) => draft.change(e.target.value)}
      onFocus={draft.focus}
      onBlur={draft.blur}
      placeholder="Untitled"
      className="border-0 px-0 text-lg font-semibold focus-visible:ring-0"
    />
  );
}

// ── Quick-promote labels ─────────────────────────────────────────────────────

const QUICK_LABELS: Record<string, string> = {
  task: 'Set priority/column',
  calendar_event: 'Schedule',
  time_log: 'Track time',
  bookmark: 'Bookmark this',
  note: 'Add note',
  habit: 'Track as habit',
  pomodoro_session: 'Start pomodoro',
};

function labelForQuickAction(type: string, fallback: string): string {
  return QUICK_LABELS[type] ?? `Add ${fallback}`;
}

// ── Color picker subcomponent ────────────────────────────────────────────────

function ColorPicker({
  value,
  onChange,
}: {
  value: string;
  onChange: (color: string) => void;
}): React.ReactElement {
  const [open, setOpen] = React.useState(false);
  const [pos, setPos] = React.useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const btnRef = React.useRef<HTMLButtonElement>(null);
  const menuRef = React.useRef<HTMLDivElement>(null);

  const openMenu = (): void => {
    if (!btnRef.current) return;
    const rect = btnRef.current.getBoundingClientRect();
    setPos({ top: rect.bottom + 4, left: rect.left });
    setOpen(true);
  };

  React.useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent): void => {
      if (
        btnRef.current && !btnRef.current.contains(e.target as Node) &&
        menuRef.current && !menuRef.current.contains(e.target as Node)
      ) setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open]);

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onClick={openMenu}
        className="h-8 w-8 rounded-md border border-border"
        style={{ backgroundColor: value }}
        aria-label="Pick color"
      />
      {open && (
        <div
          ref={menuRef}
          style={{ position: 'fixed', top: pos.top, left: pos.left, zIndex: 9999 }}
          className="grid grid-cols-5 gap-1.5 rounded-md border border-border bg-popover p-2 shadow-lg"
        >
          {COLOR_SWATCHES.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => {
                onChange(c);
                setOpen(false);
              }}
              className="h-6 w-6 rounded border border-border hover:scale-110"
              style={{ backgroundColor: c }}
            />
          ))}
        </div>
      )}
    </>
  );
}

// ── Phase J: per-entity sync badge ──────────────────────────────────────────

function SyncBadge({ state }: { state: EntitySyncState }): React.ReactElement {
  if (state === 'synced') {
    return (
      <Badge variant="outline" className="gap-1 text-xs text-muted-foreground">
        <span className="h-1.5 w-1.5 rounded-full bg-green-500" />
        Synced
      </Badge>
    );
  }
  return (
    <Badge variant="outline" className="gap-1 text-xs text-amber-600">
      <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
      Dirty
    </Badge>
  );
}
