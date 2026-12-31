import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { X } from 'lucide-react';
import { EntityRowContextMenu } from '@/ui/components/EntityRowContextMenu';
import { ToolToolbar } from '@/ui/components/ToolToolbar';
import { EmptyState } from '@/ui/components/EmptyState';
import { IconButton } from '@/ui/components/IconButton';
import { eventBus } from '@/core/events';
import { run } from '@/core/feedback';
import { deleteWithUndo } from '@/core/trash';
import { applyFilters, useFilters } from '@/core/filters';
import { useCurrentList } from '@/store/detailStore';
import { useEntityList } from '@/ui/hooks/useEntityList';
import { VirtualList } from '@/ui/components/VirtualList';
import { createEntity, updateAspect, updateCore, type AspectWithCore } from '@/core/entityStore';
import { AspectEditor } from './AspectEditor';
import { useDraft } from '@/ui/hooks/useDraft';
import { Input } from '@/ui/components/input';
import { Button } from '@/ui/components/button';
import { NOTE_TEMPLATES, type NoteTemplate } from './templates';
import { t } from '@/i18n';
import { formatDate } from '@/i18n/format';
import type { NoteAspectData } from '@syncrohws/shared-types';

// ── Types ─────────────────────────────────────────────────────────────────────

interface NoteListItem {
  id: string;
  title: string;
  preview: string;
  updated_at: string;
  created_at: string;
  tags: string[];
  color: string;
  project: string | null;
}

function rowFrom(item: AspectWithCore): NoteListItem {
  const data = item.aspect.data as Partial<NoteAspectData>;
  return {
    id: item.core.id,
    title: item.core.title || t('Untitled'),
    preview: (data.content_md ?? '').slice(0, 120),
    updated_at: item.aspect.updated_at,
    created_at: item.core.created_at,
    tags: item.core.tags,
    color: item.core.color,
    project: item.core.parent_id ?? null,
  };
}

/** The open note beside the list. */
function NotePane({ note, onTagClick }: { note: AspectWithCore; onTagClick: (tag: string) => void }): React.ReactElement {
  const failed = (): { error: string } => ({ error: t("The change couldn't be saved. Please try again.") });
  const title = useDraft(note.core.title, (value) => void run(() => updateCore(note.core.id, { title: value }), failed()));
  return (
    <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <Input
          aria-label={t('Title')}
          placeholder={t('Untitled')}
          value={title.value}
          onChange={(e) => title.change(e.target.value)}
          onFocus={title.focus}
          onBlur={title.blur}
          className="h-9 font-medium"
        />
        <Button
          variant="outline"
          size="sm"
          onClick={() => eventBus.emit('nav:open-detail-sheet', { id: note.core.id, initialAspectType: 'note' })}
        >
          {t('Details')}
        </Button>
      </div>
      <div className="min-h-0 flex-1">
        <AspectEditor
          core={note.core}
          aspect={note.aspect}
          onChange={(patch) => void run(() => updateAspect(note.aspect.id, { data: patch }), failed())}
          onTagClick={onTagClick}
        />
      </div>
    </div>
  );
}

// ── Component ─────────────────────────────────────────────────────────────────

type SortBy = 'updated' | 'created' | 'title';

export function NotesView({ toolInstanceId }: { toolInstanceId?: string }): React.ReactElement {
  const { items } = useEntityList({ type: 'note', instance: toolInstanceId ?? null });
  const notes = useMemo(() => items.map(rowFrom), [items]);
  const [filters, setFilters] = useFilters(toolInstanceId ?? 'notes');
  const [sort, setSort] = useState<SortBy>('updated');

  const filteredNotes = useMemo(
    () =>
      applyFilters(notes, filters, (n) => ({
        text: `${n.title} ${n.preview}`,
        tags: n.tags,
        project: n.project,
        date: n.updated_at,
      })).sort((a, b) =>
        sort === 'title'
          ? a.title.localeCompare(b.title)
          : sort === 'created'
            ? b.created_at.localeCompare(a.created_at)
            : b.updated_at.localeCompare(a.updated_at),
      ),
    [notes, filters, sort],
  );
  useCurrentList(filteredNotes.map((n) => n.id));

  const [selected, setSelected] = useState<string | null>(null);
  const openNote = setSelected;
  const open = items.find((item) => item.core.id === selected);

  useEffect(() => {
    const handler = ({ id, type }: { id: string; type: string }): void => {
      if (type === 'note') openNote(id);
    };
    eventBus.on('nav:open-entity', handler);
    return () => {
      eventBus.off('nav:open-entity', handler);
    };
  }, [openNote]);

  const createNote = useCallback(
    async (template?: NoteTemplate) => {
      const title = template ? template.getTitle() : '';
      const content = template ? template.getContent() : null;
      const content_json = content ? JSON.stringify(content) : '';

      const created = await run(
        () =>
          createEntity({
            core: { title },
            aspects: [
              {
                aspect_type: 'note',
                data: { content_md: '', content_json },
                tool_instance_id: toolInstanceId ?? null,
              },
            ],
          }),
        { error: t("The note couldn't be created. Please try again.") },
      );
      if (created) openNote(created.core.id);
    },
    [openNote, toolInstanceId],
  );

  const deleteNote = useCallback((id: string) => void deleteWithUndo(id, 'note'), []);

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <ToolToolbar
        instances={{ toolId: 'notes', instanceId: toolInstanceId }}
        filters={{
          value: filters,
          onChange: setFilters,
          text: true,
          tags: notes.flatMap((n) => n.tags),
          project: true,
          date: true,
        }}
        sort={{
          value: sort,
          onChange: (id) => setSort(id as SortBy),
          options: [
            { id: 'updated', label: t('Last changed') },
            { id: 'created', label: t('Newest') },
            { id: 'title', label: t('Title') },
          ],
        }}
        menu={NOTE_TEMPLATES.map((template) => ({
          label: t('New from template: {{name}}', { name: template.name }),
          onSelect: () => void createNote(template),
        }))}
        primaryAction={{ label: t('Note'), onClick: () => void createNote() }}
      />

      {notes.length === 0 ? (
        <EmptyState
          text={t('Notes hold longer texts with formatting, checklists and links.')}
          action={t('Create your first note')}
          onAction={() => void createNote()}
        />
      ) : (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <div className="flex w-72 flex-col border-r border-border bg-card/50">
            <VirtualList items={filteredNotes} rowHeight={72} getKey={(n) => n.id} className="min-h-0 flex-1">
              {(note) => (
                <EntityRowContextMenu
                  key={note.id}
                  entityId={note.id}
                  existingTypes={['note']}
                  openInitialAspectType="note"
                  onDelete={() => deleteNote(note.id)}
                >
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => openNote(note.id)}
                    onKeyDown={(e) => e.key === 'Enter' && openNote(note.id)}
                    className="flex h-full w-full cursor-pointer flex-col gap-0.5 overflow-hidden border-b border-border/50 px-3 py-2 text-left hover:bg-accent/50"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: note.color }} aria-hidden />
                        <span className="truncate text-sm font-medium text-foreground">{note.title}</span>
                      </div>
                      <IconButton
                        label={t('Delete note')}
                        className="h-5 min-w-5 opacity-60 hover:text-destructive hover:opacity-100"
                        onClick={(e) => {
                          e.stopPropagation();
                          deleteNote(note.id);
                        }}
                      >
                        <X className="h-3 w-3" aria-hidden />
                      </IconButton>
                    </div>
                    <span className="truncate text-xs text-muted-foreground">{note.preview || t('Empty note')}</span>
                    <span className="truncate text-xs text-muted-foreground">
                      {formatDate(note.updated_at)}{' '}
                      {note.tags.map((tag) => (
                        <button
                          key={tag}
                          type="button"
                          aria-label={t('Show notes tagged {{tag}}', { tag })}
                          className="mr-1 hover:underline"
                          onClick={(e) => {
                            e.stopPropagation();
                            setFilters({ tag });
                          }}
                        >
                          #{tag}
                        </button>
                      ))}
                    </span>
                  </div>
                </EntityRowContextMenu>
              )}
            </VirtualList>
            {filteredNotes.length === 0 && (
              <p className="p-6 text-center text-sm text-muted-foreground">{t('No results for these filters.')}</p>
            )}
          </div>
          {open ? (
            <NotePane key={open.core.id} note={open} onTagClick={(tag) => setFilters({ tag })} />
          ) : (
            <div className="flex flex-1 items-center justify-center px-8 text-center text-sm text-muted-foreground">
              <p>{t('Select a note from the list to open it.')}</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
