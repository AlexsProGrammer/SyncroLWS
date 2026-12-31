import * as React from 'react';
import { useWorkspaceStore } from '@/store/workspaceStore';
import { ArrowLeft, ArrowRight, Columns2, Maximize2, MoreHorizontal, PanelRight, X } from 'lucide-react';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from './sheet';
import { IconButton } from './IconButton';
import { useDetail, type DetailMode } from '@/store/detailStore';
import { useSaveStatus, type SaveStatus } from '@/ui/hooks/useSaveStatus';
import { t } from '@/i18n';
import { run } from '@/core/feedback';
import { confirmAction } from './ConfirmDialog';
import { deleteWithUndo } from '@/core/trash';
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
import { LinksPanel } from './LinksPanel';
import { openByTitle } from './openByTitle';
import { dropFiles } from './fileDrop';
import { RichTextEditor } from './RichTextEditor';
import { Popover, PopoverContent, PopoverTrigger } from './popover';
import { MAX_DETAIL_WIDTH, MIN_DETAIL_WIDTH } from '@/store/detailStore';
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
import { getAllAspectPlugins, getAspectPlugin } from '@/registry/ToolRegistry';
import { aspectLabel } from '@/i18n/labels';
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
  const save = useSaveStatus();
  const { mode, width, list, setMode, setWidth, open: openEntry } = useDetail();
  const resetSave = save.reset;
  React.useEffect(() => resetSave(), [entityId, resetSave]);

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
    void save.track(`core:${id}:${Object.keys(patch).join()}`, () => updateCore(id, patch));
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
    void save.track(`aspect:${aspect.id}:${Object.keys(dataPatch).join()}`, () =>
      updateAspect(aspect.id, { data: dataPatch }),
    );
  }

  async function handleRemoveAspect(aspect: EntityAspect): Promise<void> {
    const confirmed = await confirmAction({
      title: t('Remove “{{kind}}” from this entry?', { kind: aspectLabel(aspect.aspect_type) }),
      description: t('The entry and its other uses are kept.'),
      confirm: t('Remove'),
    });
    if (!confirmed) return;
    await run(() => removeAspect(aspect.id), { error: t("It couldn't be removed. Please try again.") });
    setActiveTab('general');
  }

  async function handleDeleteEntity(): Promise<void> {
    if (!core) return;
    if (presentTypes.includes('project')) {
      eventBus.emit('project:confirm-delete', { id: core.id });
      onOpenChange(false);
      return;
    }
    onOpenChange(false);
    await deleteWithUndo(core.id, presentTypes[0]);
  }

  const index = list.indexOf(entityId);
  const step = (by: -1 | 1): void => {
    const next = list[index + by];
    if (next) openEntry(next, 'general');
  };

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

  const Title = mode === 'overlay' ? SheetTitle : 'h2';
  const panel = (
        <>
          <div className="flex items-center gap-1">
            <IconButton label={t('Previous entry')} disabled={index <= 0} onClick={() => step(-1)}>
              <ArrowLeft className="h-4 w-4" aria-hidden />
            </IconButton>
            <IconButton label={t('Next entry')} disabled={index < 0 || index >= list.length - 1} onClick={() => step(1)}>
              <ArrowRight className="h-4 w-4" aria-hidden />
            </IconButton>
            <SaveState status={save.status} onRetry={() => void save.retry()} />
            <span className="flex-1" />
            {(
              [
                ['overlay', t('Open in front'), PanelRight],
                ['beside', t('Open beside'), Columns2],
                ['page', t('Open as page'), Maximize2],
              ] as [DetailMode, string, typeof PanelRight][]
            ).map(([value, label, Icon]) => (
              <IconButton key={value} label={label} aria-pressed={mode === value} onClick={() => setMode(value)} className={mode === value ? 'bg-accent text-foreground' : ''}>
                <Icon className="h-4 w-4" aria-hidden />
              </IconButton>
            ))}
            <IconButton label={t('Close')} onClick={() => onOpenChange(false)}>
              <X className="h-4 w-4" aria-hidden />
            </IconButton>
          </div>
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
                <Title className="sr-only">{core?.title || t('Entry')}</Title>
              </div>
              <SyncBadge state={syncState} />
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <IconButton label={t('More actions')}>
                    <MoreHorizontal className="h-4 w-4" aria-hidden />
                  </IconButton>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <ActionItems entityId={entityId} item={DropdownMenuItem} />
                  <DropdownMenuItem onSelect={handleDeleteEntity} className="text-destructive">
                    {t('Delete entry')}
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
                  title={t('Click to remove')}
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
                placeholder={t('add tag…')}
                className="h-7 w-32 border-0 px-1 text-xs focus-visible:ring-0"
              />
            </div>
          </SheetHeader>

          <Tabs value={activeTab} onValueChange={setActiveTab} className="flex flex-1 flex-col overflow-hidden">
            <TabsList className="m-3 mb-0 justify-start overflow-x-auto">
              <TabsTrigger value="general">{t('General')}</TabsTrigger>
              {aspects.map((a) => {
                const plugin = getAspectPlugin(a.aspect_type);
                return (
                  <TabsTrigger key={a.id} value={a.aspect_type} className="gap-1.5">
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: core?.color ?? '#6366f1' }}
                    />
                    {aspectLabel(a.aspect_type)}
                  </TabsTrigger>
                );
              })}
              {missingAspectPlugins.length > 0 && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="sm" className="ml-1 h-7 px-2 text-xs">
                      {t('+ Add')}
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
                        {aspectLabel(p.type)}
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
                      {t('Add to…')}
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
                            {labelForQuickAction(p.type, aspectLabel(p.type))}
                          </Button>
                        );
                      })}
                    </div>
                  </div>
                )}
                <div className="flex min-h-0 flex-1 flex-col">
                  <label className="text-xs font-medium text-muted-foreground">{t('Description')}</label>
                  <div className="mt-1 flex min-h-0 flex-1 flex-col overflow-hidden rounded-md border border-input bg-transparent">
                    {core && (
                      <RichTextEditor
                        key={core.id}
                        contentJson={core.description_json}
                        contentMd={core.description}
                        readOnly={viewOnly}
                        placeholder={t('Describe this entry…')}
                        minHeight={120}
                        autosaveMs={600}
                        showToolbar
                        onWikiLinkClick={(title) => void openByTitle(title)}
                        features={{
                          wikiLinks: true,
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
                  <label className="text-xs font-medium text-muted-foreground">{t('Also used as')}</label>
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {aspects.length === 0 && (
                      <span className="text-xs text-muted-foreground">
                        {t('This entry is used as nothing else yet. Use “+ Add” above.')}
                      </span>
                    )}
                    {aspects.map((a) => {
                      const plugin = getAspectPlugin(a.aspect_type);
                      return (
                        <Badge key={a.id} variant="outline" className="gap-1">
                          {aspectLabel(a.aspect_type)}
                        </Badge>
                      );
                    })}
                  </div>
                </div>
                <LinksPanel entityId={entityId} />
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
                    <React.Suspense fallback={<p className="text-sm text-muted-foreground">{t('Loading…')}</p>}>
                      <plugin.editorComponent
                        core={core}
                        aspect={a}
                        onChange={(data) => patchAspect(a, data)}
                        onRemove={() => void handleRemoveAspect(a)}
                      />
                    </React.Suspense>
                  ) : (
                    <div className="text-sm text-muted-foreground">
                      {t('There is no editor for “{{kind}}”.', { kind: a.aspect_type })}
                    </div>
                  )}
                  </fieldset>
                </TabsContent>
              );
            })}
          </Tabs>
        </>
  );

  return (
    <>
      {mode === 'overlay' ? (
        <Sheet open={open} onOpenChange={onOpenChange}>
          <SheetContent
            side="right"
            className="flex max-w-[95vw] flex-col gap-0 p-4 sm:max-w-[95vw]"
            style={{ width }}
            {...dropFiles(entityId)}
          >
            <ResizeHandle width={width} onResize={setWidth} />
            {panel}
          </SheetContent>
        </Sheet>
      ) : (
        <Docked
          page={mode === 'page'}
          width={width}
          onResize={setWidth}
          onClose={() => onOpenChange(false)}
          dropProps={dropFiles(entityId)}
        >
          {panel}
        </Docked>
      )}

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

// ── Frame ────────────────────────────────────────────────────────────────────

/** The panel next to the view, or in its place. Not a dialog: the view stays usable. */
function Docked({
  page,
  width,
  onResize,
  onClose,
  dropProps,
  children,
}: {
  page: boolean;
  width: number;
  onResize: (width: number) => void;
  onClose: () => void;
  dropProps: React.HTMLAttributes<HTMLElement>;
  children: React.ReactNode;
}): React.ReactElement {
  const ref = React.useRef<HTMLElement>(null);
  React.useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    return () => before?.focus?.();
  }, []);
  return (
    <aside
      ref={ref}
      tabIndex={-1}
      aria-label={t('Details')}
      className={`relative flex min-h-0 flex-col border-l border-border bg-background p-4 ${page ? 'min-w-0 flex-1' : 'shrink-0'}`}
      style={page ? undefined : { width, maxWidth: '60vw' }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.defaultPrevented) onClose();
      }}
      {...dropProps}
    >
      {!page && <ResizeHandle width={width} onResize={onResize} />}
      {children}
    </aside>
  );
}

/** The left edge: drag it, or use the arrow keys. */
function ResizeHandle({ width, onResize }: { width: number; onResize: (width: number) => void }): React.ReactElement {
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={t('Width of the details')}
      aria-valuenow={width}
      aria-valuemin={MIN_DETAIL_WIDTH}
      aria-valuemax={MAX_DETAIL_WIDTH}
      tabIndex={0}
      className="absolute inset-y-0 left-0 w-1.5 cursor-col-resize hover:bg-primary/30"
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft') onResize(width + 40);
        if (e.key === 'ArrowRight') onResize(width - 40);
      }}
      onPointerDown={(e) => {
        const start = e.clientX;
        const move = (m: PointerEvent): void => onResize(width + start - m.clientX);
        const up = (): void => {
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', up);
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        e.preventDefault();
      }}
    />
  );
}

function SaveState({ status, onRetry }: { status: SaveStatus; onRetry: () => void }): React.ReactElement {
  return (
    <span role="status" className="ml-2 text-xs text-muted-foreground">
      {status === 'saving' && t('Saving…')}
      {status === 'saved' && t('Saved')}
      {status === 'error' && (
        <span className="text-destructive">
          {t('Couldn’t save')}{' '}
          <button type="button" className="underline" onClick={onRetry}>
            {t('Try again')}
          </button>
        </span>
      )}
    </span>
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
      placeholder={t('Untitled')}
      className="border-0 px-0 text-lg font-semibold focus-visible:ring-0"
    />
  );
}

// ── Quick-promote labels ─────────────────────────────────────────────────────

function labelForQuickAction(type: string, label: string): string {
  const labels: Record<string, string> = {
    task: t('Set priority/column'),
    calendar_event: t('Schedule'),
    time_log: t('Track time'),
    bookmark: t('Bookmark this'),
    note: t('Add note'),
    habit: t('Track as habit'),
    pomodoro_session: t('Start pomodoro'),
  };
  return labels[type] ?? t('Add {{kind}}', { kind: label });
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
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="h-8 w-8 shrink-0 rounded-md border border-border"
          style={{ backgroundColor: value }}
          aria-label={t('Pick color')}
          title={t('Pick color')}
        />
      </PopoverTrigger>
      <PopoverContent align="start" className="z-[60] grid w-auto grid-cols-5 gap-1.5 p-2">
        {COLOR_SWATCHES.map((c) => (
          <button
            key={c}
            type="button"
            aria-label={c}
            title={c}
            aria-pressed={c === value}
            onClick={() => {
              onChange(c);
              setOpen(false);
            }}
            className={`h-6 w-6 rounded border hover:scale-110 ${c === value ? 'border-2 border-foreground' : 'border-border'}`}
            style={{ backgroundColor: c }}
          />
        ))}
      </PopoverContent>
    </Popover>
  );
}

// ── Phase J: per-entity sync badge ──────────────────────────────────────────

function SyncBadge({ state }: { state: EntitySyncState }): React.ReactElement {
  if (state === 'synced') {
    return (
      <Badge variant="outline" className="gap-1 text-xs text-muted-foreground">
        <span className="h-1.5 w-1.5 rounded-full bg-green-500" aria-hidden />
        {t('Synced')}
      </Badge>
    );
  }
  return (
    <Badge variant="outline" className="gap-1 text-xs text-amber-700 dark:text-amber-400">
      <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
      {t('Not synced yet')}
    </Badge>
  );
}
