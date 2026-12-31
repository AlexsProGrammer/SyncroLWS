/**
 * BookmarksView — Hybrid-entity edition.
 * Title/desc/color/tags live on EntityCore; url/pinned on bookmark aspect.
 */
import React, { useState, useEffect, useCallback } from 'react';
import { eventBus } from '@/core/events';
import { useEntityEvents } from '@/ui/hooks/useEntityEvents';
import {
  createEntity,
  listByAspect,
  updateAspect,
  type AspectWithCore,
} from '@/core/entityStore';
import { Button } from '@/ui/components/button';
import { Input } from '@/ui/components/input';
import { Badge } from '@/ui/components/badge';
import { Pencil, Pin, Trash2 } from 'lucide-react';
import { ToolToolbar } from '@/ui/components/ToolToolbar';
import { EmptyState } from '@/ui/components/EmptyState';
import { IconButton } from '@/ui/components/IconButton';
import { deleteWithUndo } from '@/core/trash';
import { run, reportError } from '@/core/feedback';
import { applyFilters, useFilters } from '@/core/filters';
import { useCurrentList } from '@/store/detailStore';
import { t } from '@/i18n';
import { EntityRowContextMenu } from '@/ui/components/EntityRowContextMenu';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/ui/components/dialog';
import type { BookmarkAspectData } from '@syncrohws/shared-types';
import { normalizeUrl } from '@/lib/url';
import { domainOf, fillFromPage, openBookmark } from './pageInfo';
import { Favicon } from './Favicon';

// ── Helpers ───────────────────────────────────────────────────────────────────

function dataOf(item: AspectWithCore): Partial<BookmarkAspectData> {
  return item.aspect.data as Partial<BookmarkAspectData>;
}

const PRESET_COLORS = [
  '#3b82f6', '#22c55e', '#ef4444', '#f59e0b', '#8b5cf6',
  '#ec4899', '#06b6d4', '#f97316', '#6366f1', '#14b8a6',
];

// ── Component ─────────────────────────────────────────────────────────────────

export function BookmarksView({ toolInstanceId }: { toolInstanceId?: string }): React.ReactElement {
  const [bookmarks, setBookmarks] = useState<AspectWithCore[]>([]);
  const [filters, setFilters] = useFilters(toolInstanceId ?? 'bookmarks');
  const [pinnedOnly, setPinnedOnly] = useState('');
  const [sort, setSort] = useState('pinned');
  const [showCreateDialog, setShowCreateDialog] = useState(false);

  // Create form
  const [newUrl, setNewUrl] = useState('');
  const [newTitle, setNewTitle] = useState('');
  const [newDescription, setNewDescription] = useState('');
  const [newColor, setNewColor] = useState('#3b82f6');
  const [newTags, setNewTags] = useState('');
  const [newPinned, setNewPinned] = useState(false);

  // ── Load ──────────────────────────────────────────────────────────────────

  const load = useCallback(async () => {
    try {
      const items = await listByAspect('bookmark', { tool_instance_id: toolInstanceId ?? null });
      setBookmarks(items);
    } catch (err) {
      reportError(t("The bookmarks couldn't be loaded. Please try again."), err);
    }
  }, [toolInstanceId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEntityEvents(load, { aspectType: 'bookmark' });

  // ── Create ────────────────────────────────────────────────────────────────

  const createBookmark = useCallback(async () => {
    if (!newUrl.trim()) return;
    const url = normalizeUrl(newUrl);
    if (!url) return;
    const tags = newTags.split(',').map((t) => t.trim()).filter(Boolean);
    try {
      const created = await createEntity({
        core: {
          title: newTitle.trim() || domainOf(url),
          description: newDescription.trim(),
          color: newColor,
          tags,
        },
        aspects: [
          { aspect_type: 'bookmark', data: { url, pinned: newPinned, favicon_hash: null }, tool_instance_id: toolInstanceId ?? null },
        ],
      });
      setNewUrl('');
      setNewTitle('');
      setNewDescription('');
      setNewColor('#3b82f6');
      setNewTags('');
      setNewPinned(false);
      setShowCreateDialog(false);
      void fillFromPage(created.core.id, url);
    } catch (err) {
      reportError(t("The bookmark couldn't be saved. Please try again."), err);
    }
  }, [newUrl, newTitle, newDescription, newColor, newTags, newPinned, toolInstanceId]);

  // ── Toggle pin ────────────────────────────────────────────────────────────

  const togglePin = useCallback(async (item: AspectWithCore) => {
    try {
      await updateAspect(item.aspect.id, {
        data: { pinned: !(dataOf(item).pinned ?? false) },
      });
    } catch (err) {
      reportError(t("The bookmark couldn't be saved. Please try again."), err);
    }
  }, []);

  // ── Delete ────────────────────────────────────────────────────────────────

  const deleteBookmark = useCallback((id: string) => deleteWithUndo(id, 'bookmark'), []);

  // ── Open in detail sheet ──────────────────────────────────────────────────

  const openDetail = useCallback((id: string) => {
    eventBus.emit('nav:open-detail-sheet', { id, initialAspectType: 'bookmark' });
  }, []);

  useEffect(() => {
    const onNav = ({ id, type }: { id: string; type: string }): void => {
      if (type === 'bookmark') openDetail(id);
    };
    eventBus.on('nav:open-entity', onNav);
    return () => { eventBus.off('nav:open-entity', onNav); };
  }, [openDetail]);

  // ── Inline color update via grid border (kept in core) ────────────────────

  // (Removed inline edit dialog — now uses universal sheet.)

  const allTags = Array.from(new Set(bookmarks.flatMap((b) => b.core.tags))).sort();

  const filtered = applyFilters(bookmarks, filters, (b) => ({
    text: `${b.core.title} ${dataOf(b).url ?? ''} ${b.core.description} ${b.core.tags.join(' ')}`,
    tags: b.core.tags,
    project: b.core.parent_id,
    date: b.core.created_at,
  }))
    .filter((b) => !pinnedOnly || !!dataOf(b).pinned)
    .sort((a, b) => {
      if (sort === 'title') return a.core.title.localeCompare(b.core.title);
      if (sort === 'newest') return b.core.created_at.localeCompare(a.core.created_at);
      return Number(dataOf(b).pinned ?? false) - Number(dataOf(a).pinned ?? false);
    });
  useCurrentList(filtered.map((b) => b.core.id));

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <ToolToolbar
        instances={{ toolId: 'bookmarks', instanceId: toolInstanceId }}
        filters={{
          value: filters,
          onChange: setFilters,
          text: true,
          tags: allTags,
          project: true,
          date: true,
          extra: [{ label: t('All bookmarks'), value: pinnedOnly, onChange: setPinnedOnly, options: [{ id: 'pinned', label: t('Pinned') }] }],
        }}
        sort={{
          value: sort,
          onChange: setSort,
          options: [
            { id: 'pinned', label: t('Pinned first') },
            { id: 'newest', label: t('Newest') },
            { id: 'title', label: t('Title') },
          ],
        }}
        primaryAction={{ label: t('Bookmark'), onClick: () => setShowCreateDialog(true) }}
      />

      {/* ── Bookmark grid ──────────────────────────────────── */}
      <div className="flex flex-1 flex-col overflow-auto p-4">
        {bookmarks.length === 0 ? (
          <EmptyState text={t('Bookmarks keep web links with tags, ready to find again.')} action={t('Add a bookmark')} onAction={() => setShowCreateDialog(true)} />
        ) : filtered.length === 0 ? (
          <EmptyState text={t('No results for these filters.')} />
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-3">
            {filtered.map((item) => {
              const data = dataOf(item);
              const url = data.url ?? '';
              return (
                <EntityRowContextMenu
                  key={item.core.id}
                  entityId={item.core.id}
                  existingTypes={['bookmark']}
                  openInitialAspectType="bookmark"
                  onDelete={() => void deleteBookmark(item.core.id)}
                >
                <div
                  className="group relative flex flex-col gap-2 rounded-lg border bg-card p-3.5 transition-colors hover:border-primary/30"
                  style={{ borderLeftColor: item.core.color, borderLeftWidth: '3px' }}
                >
                  {data.pinned && (
                    <Pin className="absolute right-2 top-2 h-3.5 w-3.5 fill-current text-yellow-700 dark:text-yellow-400" aria-label={t('Pinned')} />
                  )}

                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => openDetail(item.core.id)}
                    onKeyDown={(e) => {
                      if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                        e.preventDefault();
                        openDetail(item.core.id);
                      }
                    }}
                    className="cursor-pointer"
                  >
                    <div className="flex items-center gap-2 pr-5">
                      <Favicon hash={data.favicon_hash} />
                      <a
                        href={url}
                        className="min-w-0 truncate text-sm font-medium text-foreground underline-offset-2 hover:underline"
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          openBookmark(url);
                        }}
                        onAuxClick={(e) => e.preventDefault()}
                      >
                        {item.core.title}
                      </a>
                    </div>
                    <p className="mt-0.5 text-xs text-muted-foreground">{domainOf(url)}</p>
                  </div>

                  {item.core.description && (
                    <p
                      className="line-clamp-2 cursor-pointer text-xs text-muted-foreground"
                      onClick={() => openDetail(item.core.id)}
                    >
                      {item.core.description}
                    </p>
                  )}

                  {item.core.tags.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {item.core.tags.map((tag) => (
                        <Badge key={tag} variant="outline" className="text-xs">
                          {tag}
                        </Badge>
                      ))}
                    </div>
                  )}

                  <div className="flex items-center gap-1">
                    <IconButton label={data.pinned ? t('Unpin') : t('Pin')} aria-pressed={!!data.pinned} onClick={() => void togglePin(item)}>
                      <Pin className={`h-3.5 w-3.5 ${data.pinned ? 'fill-current' : ''}`} aria-hidden />
                    </IconButton>
                    <IconButton label={t('Edit')} onClick={() => openDetail(item.core.id)}>
                      <Pencil className="h-3.5 w-3.5" aria-hidden />
                    </IconButton>
                    <IconButton label={t('Delete')} className="hover:text-destructive" onClick={() => void deleteBookmark(item.core.id)}>
                      <Trash2 className="h-3.5 w-3.5" aria-hidden />
                    </IconButton>
                  </div>
                </div>
                </EntityRowContextMenu>
              );
            })}
          </div>
        )}
      </div>

      {/* ── Create dialog ──────────────────────────────────── */}
      <Dialog open={showCreateDialog} onOpenChange={setShowCreateDialog}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{t('Add a bookmark')}</DialogTitle>
          </DialogHeader>

          <div className="mt-2 space-y-3">
            <div>
              <label className="mb-1 block text-xs text-muted-foreground">{t('Address')}</label>
              <Input value={newUrl} onChange={(e) => setNewUrl(e.target.value)} placeholder="https://…" autoFocus aria-label={t('Address')} aria-invalid={!!newUrl.trim() && !normalizeUrl(newUrl)} />
              {newUrl.trim() && !normalizeUrl(newUrl) && (
                <p role="alert" className="mt-1 text-xs text-red-700 dark:text-red-400">{t('Enter a web address (http or https).')}</p>
              )}
            </div>
            <div>
              <label className="mb-1 block text-xs text-muted-foreground">{t('Title')}</label>
              <Input value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder={t('Taken from the address')} aria-label={t('Title')} />
            </div>
            <div>
              <label className="mb-1 block text-xs text-muted-foreground">{t('Description')}</label>
              <Input value={newDescription} onChange={(e) => setNewDescription(e.target.value)} placeholder={t('Optional')} aria-label={t('Description')} />
            </div>
            <div>
              <label className="mb-1 block text-xs text-muted-foreground">{t('Tags (separated by commas)')}</label>
              <Input value={newTags} onChange={(e) => setNewTags(e.target.value)} placeholder={t('dev, docs, tools')} aria-label={t('Tags')} />
            </div>

            <div>
              <label className="mb-1 block text-xs text-muted-foreground">{t('Color')}</label>
              <div className="flex flex-wrap gap-1.5">
                {PRESET_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    aria-label={c}
                    title={c}
                    aria-pressed={newColor === c}
                    onClick={() => setNewColor(c)}
                    className="h-6 w-6 rounded-full border-2 transition-transform hover:scale-110"
                    style={{
                      backgroundColor: c,
                      borderColor: newColor === c ? 'hsl(var(--foreground))' : 'transparent',
                    }}
                  />
                ))}
              </div>
            </div>

            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <input type="checkbox" checked={newPinned} onChange={(e) => setNewPinned(e.target.checked)} />
              {t('Pin to top')}
            </label>

            <Button onClick={() => void createBookmark()} className="w-full" disabled={!normalizeUrl(newUrl)}>
              {t('Save bookmark')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
