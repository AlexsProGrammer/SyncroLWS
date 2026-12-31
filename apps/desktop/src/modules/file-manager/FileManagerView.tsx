/**
 * FileManagerView — Browse, upload, preview workspace files.
 *
 * Every `file_attachment` entry is listed, also those whose content is only on
 * the server. `core/fileStore.ts` stores and transfers the content.
 */
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { fileUsage, renameFile, type FileUse } from '@/core/files';
import { promptText } from '@/ui/components/ConfirmDialog';
import { FilePreview } from './FilePreview';
import { getCurrentWorkspaceId, openWorkspaceDB, type WorkspaceHandle } from '@/core/db';
import { eventBus } from '@/core/events';
import { useEntityEvents } from '@/ui/hooks/useEntityEvents';
import { createEntity, listByAspect } from '@/core/entityStore';
import { deleteWithUndo } from '@/core/trash';
import { run, reportError } from '@/core/feedback';
import { applyFilters, useFilters } from '@/core/filters';
import { useCurrentList } from '@/store/detailStore';
import { ToolToolbar } from '@/ui/components/ToolToolbar';
import { EmptyState } from '@/ui/components/EmptyState';
import { IconButton } from '@/ui/components/IconButton';
import { Archive, File, FileJson, FileText, Film, Image, Music, Trash2, Upload } from 'lucide-react';
import { formatDate } from '@/i18n/format';
import { t } from '@/i18n';
import {
  autoDownloadMb,
  getFile,
  importFile,
  listTransfers,
  localFile,
  queue,
  setAutoDownloadMb,
  syncFiles,
} from '@/core/fileStore';
import type { FileAttachmentAspectData } from '@syncrohws/shared-types';
import { Button } from '@/ui/components/button';
import { Badge } from '@/ui/components/badge';
import { VirtualList } from '@/ui/components/VirtualList';
import { ProjectChip } from '@/ui/components/ProjectPicker';
import { listProjects, loadTree, projectIn } from '@/core/projects';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/ui/components/dialog';

// ── Types ─────────────────────────────────────────────────────────────────────

/** Where the content of a file is. */
type FileState = 'local' | 'server' | 'uploading' | 'failed';

interface FileItem {
  hash: string;
  /** Empty if the content is not on this device. */
  local_path: string;
  mime_type: string;
  size_bytes: number;
  created_at: string;
  /** Display name from the file_attachment aspect. */
  name: string;
  entity_id: string;
  aspect_id: string;
  project_id: string | null;
  project_name?: string;
  state: FileState;
  error: string | null;
}

const stateLabel = (state: FileState): string =>
  ({ local: t('On this device'), server: t('Only on the server'), uploading: t('Waiting for upload'), failed: t('Failed') })[state];

async function workspace(): Promise<WorkspaceHandle | null> {
  const id = getCurrentWorkspaceId();
  return id ? openWorkspaceDB(id) : null;
}

type ViewMode = 'grid' | 'list';

// ── Helpers ───────────────────────────────────────────────────────────────────

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1073741824) return `${(bytes / 1048576).toFixed(1)} MB`;
  return `${(bytes / 1073741824).toFixed(1)} GB`;
}

function FileIcon({ mime, className }: { mime: string; className: string }): React.ReactElement {
  const Icon = mime.startsWith('image/')
    ? Image
    : mime.startsWith('video/')
      ? Film
      : mime.startsWith('audio/')
        ? Music
        : mime.includes('zip') || mime.includes('tar')
          ? Archive
          : mime.includes('json') || mime.includes('xml')
            ? FileJson
            : mime === 'application/pdf' || mime.startsWith('text/')
              ? FileText
              : File;
  return <Icon className={className} aria-hidden />;
}

// ── Component ─────────────────────────────────────────────────────────────────

export function FileManagerView({ toolInstanceId }: { toolInstanceId?: string }): React.ReactElement {
  const [files, setFiles] = useState<FileItem[]>([]);
  const [filters, setFilters] = useFilters(toolInstanceId ?? 'file-manager');
  const [sort, setSort] = useState('newest');
  const [viewMode, setViewMode] = useState<ViewMode>('grid');
  const [dragOver, setDragOver] = useState(false);
  const [previewFile, setPreviewFile] = useState<FileItem | null>(null);
  const [usage, setUsage] = useState<FileUse[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const [autoMb, setAutoMb] = useState<number | null>(null);

  // ── Load files ────────────────────────────────────────────────────────────

  const loadFiles = useCallback(async () => {
    try {
      const ws = await workspace();
      if (!ws) return;
      const transfers = await listTransfers(ws);
      const tree = await loadTree();
      const names = new Map((await listProjects()).map((p) => [p.id, p.title]));
      const items: FileItem[] = [];
      for (const { core, aspect } of await listByAspect('file_attachment')) {
        const data = aspect.data as Partial<FileAttachmentAspectData>;
        const hash = data.hash;
        if (!hash) continue;
        const local = await localFile(ws, hash);
        const transfer = transfers.find(
          (transfer) => transfer.hash === hash && transfer.direction === (local ? 'up' : 'down'),
        );
        const failed = transfer?.state === 'failed';
        items.push({
          hash,
          local_path: local?.local_path ?? '',
          mime_type: data.mime_type ?? 'application/octet-stream',
          size_bytes: data.size_bytes ?? 0,
          created_at: core.created_at,
          name: data.name || core.title || t('Untitled'),
          entity_id: core.id,
          aspect_id: aspect.id,
          project_id: projectIn(tree, core.id),
          project_name: tree.get(projectIn(tree, core.id) ?? '') ? names.get(projectIn(tree, core.id)!) : undefined,
          state: failed
            ? 'failed'
            : !local
              ? 'server'
              : transfer?.state === 'pending'
                ? 'uploading'
                : 'local',
          error: failed ? transfer.last_error : null,
        });
      }
      items.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
      setFiles(items);
    } catch (err) {
      reportError(t("The files couldn't be loaded. Please try again."), err);
    }
  }, []);

  useEffect(() => {
    void loadFiles();
    void autoDownloadMb().then(setAutoMb);
    eventBus.on('files:changed', loadFiles);
    return () => eventBus.off('files:changed', loadFiles);
  }, [loadFiles]);

  useEntityEvents(loadFiles, { aspectType: 'file_attachment' });

  // ── Upload handler ────────────────────────────────────────────────────────

  const uploadFiles = useCallback(
    async (fileList: FileList) => {
      const ws = await workspace();
      if (!ws) return;
      let successCount = 0;

      for (const file of Array.from(fileList)) {
        try {
          const stored = await importFile(ws, file, file.name);
          await createEntity({
            core: { title: file.name, icon: 'files', tags: [] },
            aspects: [
              {
                aspect_type: 'file_attachment',
                data: {
                  hash: stored.hash,
                  name: file.name,
                  mime_type: stored.mime_type,
                  size_bytes: file.size,
                },
              },
            ],
          });
          successCount++;
        } catch (err) {
          reportError(t('“{{name}}” couldn’t be added. Please try again.', { name: file.name }), err);
        }
      }

      if (successCount > 0) {
        eventBus.emit('notification:show', {
          title: t('Import complete'),
          body: t('{{count}} files imported', { count: successCount }),
          type: 'info',
        });
        void syncFiles();
      }

      void loadFiles();
    },
    [loadFiles],
  );

  // ── Drag and drop ─────────────────────────────────────────────────────────

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(true);
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setDragOver(false);
      if (e.dataTransfer.files.length > 0) {
        void uploadFiles(e.dataTransfer.files);
      }
    },
    [uploadFiles],
  );

  // ── Delete file ───────────────────────────────────────────────────────────

  // The content stays on this device until the entry is deleted for good.
  const deleteFile = useCallback((item: FileItem) => void deleteWithUndo(item.entity_id, 'file'), []);

  // ── Preview ───────────────────────────────────────────────────────────────

  const openPreview = useCallback((item: FileItem) => {
    setPreviewFile(item);
    setUsage([]);
    void fileUsage(item.entity_id, item.hash)
      .then(setUsage)
      .catch((err) => reportError(t('The uses of the file could not be read.'), err));
  }, []);

  const openOutside = (item: FileItem): void =>
    void run(
      async () => {
        if (!(await invoke<boolean>('open_file', { path: item.local_path, name: item.name }))) {
          eventBus.emit('notification:show', {
            title: t('Not opened'),
            body: t('Files of this kind could run programs. Use “Save as…” and open it yourself if you trust it.'),
            type: 'info',
          });
        }
      },
      { error: t("The file couldn't be opened.") },
    );

  const saveAs = (item: FileItem): void =>
    void run(() => invoke('save_file_as', { path: item.local_path, name: item.name }), {
      error: t("The file couldn't be saved."),
    });

  const rename = async (item: FileItem): Promise<void> => {
    const name = (await promptText({ title: t('Rename file'), value: item.name, confirm: t('Rename') }))?.trim();
    if (!name || name === item.name) return;
    await run(() => renameFile(item.entity_id, item.aspect_id, name), {
      error: t("The change couldn't be saved. Please try again."),
    });
    setPreviewFile((shown) => (shown?.entity_id === item.entity_id ? { ...shown, name } : shown));
  };

  // ── Download and open ────────────────────────────────────────────────────

  /** Download a file that is only on the server, or try a failed upload again. */
  const fetchFile = useCallback(
    async (item: FileItem): Promise<void> => {
      try {
        const ws = await workspace();
        if (!ws) return;
        if (item.local_path) {
          await queue(ws, item.hash, 'up');
          await syncFiles();
        } else {
          await getFile(ws, item.hash);
        }
      } catch (err) {
        reportError(t("The file couldn't be transferred. Please try again."), err);
      }
      void loadFiles();
    },
    [loadFiles],
  );

  const open = (item: FileItem): void => {
    if (!item.local_path || item.state === 'failed') void fetchFile(item);
    else openPreview(item);
  };

  // ── Filtered list ─────────────────────────────────────────────────────────

  const filtered = applyFilters(files, filters, (f) => ({
    text: `${f.name} ${f.mime_type}`,
    project: f.project_id,
    date: f.created_at,
  }));
  if (sort === 'name') filtered.sort((a, b) => a.name.localeCompare(b.name));
  if (sort === 'size') filtered.sort((a, b) => b.size_bytes - a.size_bytes);
  useCurrentList(filtered.map((f) => f.entity_id));

  // ── Stats ─────────────────────────────────────────────────────────────────

  const totalSize = files.reduce((acc, f) => acc + f.size_bytes, 0);

  const chooseAuto = (mb: number): void => {
    setAutoMb(mb);
    void run(() => setAutoDownloadMb(mb).then(syncFiles), { error: t("The choice couldn't be saved. Please try again.") });
  };

  return (
    <div
      className="flex flex-1 flex-col overflow-hidden"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <ToolToolbar
        instances={{ toolId: 'file-manager', instanceId: toolInstanceId }}
        views={{
          value: viewMode,
          onChange: (id) => setViewMode(id as ViewMode),
          options: [{ id: 'grid', label: t('Grid') }, { id: 'list', label: t('List') }],
        }}
        filters={{ value: filters, onChange: setFilters, text: true, project: true, date: true }}
        sort={{
          value: sort,
          onChange: setSort,
          options: [{ id: 'newest', label: t('Newest') }, { id: 'name', label: t('Name') }, { id: 'size', label: t('Size') }],
        }}
        menu={[0, 10, 100, 1024].map((mb) => ({
          label: `${(autoMb ?? 10) === mb ? '✓ ' : ''}${mb === 0 ? t('Download nothing automatically') : t('Download automatically up to {{size}}', { size: formatSize(mb * 1048576) })}`,
          onSelect: () => chooseAuto(mb),
        }))}
        primaryAction={{ label: t('File'), onClick: () => inputRef.current?.click() }}
      />
      <input
        ref={inputRef}
        type="file"
        multiple
        aria-label={t('Upload files')}
        className="hidden"
        onChange={(e) => {
          if (e.target.files) void uploadFiles(e.target.files);
          e.target.value = '';
        }}
      />
      {files.length > 0 && (
        <p className="px-4 pt-2 text-xs text-muted-foreground">
          {t('{{count}} files', { count: files.length })} · {formatSize(totalSize)}
        </p>
      )}

      {/* ── Drop zone overlay ──────────────────────────────────────── */}
      {dragOver && (
        <div className="pointer-events-none absolute inset-0 z-50 flex items-center justify-center rounded-xl border-2 border-dashed border-primary bg-primary/5">
          <div className="text-center">
            <Upload className="mx-auto mb-2 h-12 w-12 text-primary" aria-hidden />
            <p className="text-sm font-medium text-primary">{t('Drop files here')}</p>
          </div>
        </div>
      )}

      {/* ── File list ──────────────────────────────────────────────── */}
      <div className="flex min-h-0 flex-1 flex-col p-4">
        {files.length === 0 ? (
          <EmptyState text={t('Files are kept with your entries and can be opened on every device. Drop them here or upload them.')} action={t('Upload files')} onAction={() => inputRef.current?.click()} />
        ) : filtered.length === 0 ? (
          <EmptyState text={t('No results for these filters.')} />
        ) : viewMode === 'grid' ? (
          <VirtualList key="grid" items={filtered} rowHeight={176} minColumnWidth={160} getKey={(f) => f.entity_id} className="min-h-0 flex-1">
            {(f) => (
              <div
                className="group relative flex h-[168px] flex-col items-center gap-2 rounded-lg border border-border bg-card p-3 transition-colors hover:border-primary/30 cursor-pointer"
                onClick={() => open(f)}
                role="button"
                tabIndex={0}
                aria-label={f.name}
                onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && open(f)}
              >
                {f.mime_type.startsWith('image/') && f.local_path ? (
                  <img
                    src={convertFileSrc(f.local_path)}
                    alt={f.name}
                    className="h-20 w-full rounded object-cover"
                    loading="lazy"
                  />
                ) : (
                  <FileIcon mime={f.mime_type} className="h-9 w-9 text-muted-foreground" />
                )}
                <p className="w-full truncate text-center text-xs font-medium text-foreground">
                  {f.name}
                </p>
                <p className="text-xs text-muted-foreground">{formatSize(f.size_bytes)}</p>
                <ProjectChip entityId={f.entity_id} projectId={f.project_id} name={f.project_name} />
                <p
                  className={`text-xs ${f.state === 'failed' ? 'text-destructive' : 'text-muted-foreground'}`}
                  title={f.error ?? undefined}
                >
                  {stateLabel(f.state)}
                </p>

                <IconButton
                  label={t('Delete {{name}}', { name: f.name })}
                  onClick={(e) => {
                    e.stopPropagation();
                    deleteFile(f);
                  }}
                  className="absolute right-1 top-1 h-6 min-w-6 opacity-70 hover:text-destructive hover:opacity-100"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden />
                </IconButton>
              </div>
            )}
          </VirtualList>
        ) : (
          <VirtualList key="list" items={filtered} rowHeight={52} getKey={(f) => f.entity_id} className="min-h-0 flex-1">
            {(f) => (
              <div
                className="group flex h-12 items-center gap-3 rounded-lg border border-border bg-card px-3 py-2 text-sm transition-colors hover:border-primary/30 cursor-pointer"
                onClick={() => open(f)}
                role="button"
                tabIndex={0}
                aria-label={f.name}
                onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && open(f)}
              >
                <FileIcon mime={f.mime_type} className="h-5 w-5 text-muted-foreground" />
                <div className="flex-1 overflow-hidden">
                  <p className="truncate font-medium text-foreground">{f.name}</p>
                  <p className="text-xs text-muted-foreground">{f.mime_type}</p>
                </div>
                <span
                  className={`text-xs ${f.state === 'failed' ? 'text-destructive' : 'text-muted-foreground'}`}
                  title={f.error ?? undefined}
                >
                  {stateLabel(f.state)}
                </span>
                <ProjectChip entityId={f.entity_id} projectId={f.project_id} name={f.project_name} />
                <Badge variant="outline" className="text-xs">{formatSize(f.size_bytes)}</Badge>
                <span className="text-xs text-muted-foreground">
                  {formatDate(f.created_at)}
                </span>
                <IconButton
                  label={t('Delete {{name}}', { name: f.name })}
                  onClick={(e) => {
                    e.stopPropagation();
                    deleteFile(f);
                  }}
                  className="hover:text-destructive"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden />
                </IconButton>
              </div>
            )}
          </VirtualList>
        )}
      </div>

      {/* ── Preview modal ──────────────────────────────────────────── */}
      <Dialog open={!!previewFile} onOpenChange={(open) => !open && setPreviewFile(null)}>
        <DialogContent className="max-w-2xl max-h-[80vh] overflow-auto">
          <DialogHeader>
            <DialogTitle className="truncate">{previewFile?.name}</DialogTitle>
          </DialogHeader>

          {previewFile && (
            <div className="mt-2">
              <FilePreview
                path={previewFile.local_path}
                name={previewFile.name}
                mime={previewFile.mime_type}
                size={previewFile.size_bytes}
              />

              <div className="mt-3 flex flex-wrap gap-2">
                <Button size="sm" onClick={() => openOutside(previewFile)}>{t('Open')}</Button>
                <Button size="sm" variant="outline" onClick={() => saveAs(previewFile)}>{t('Save as…')}</Button>
                <Button size="sm" variant="outline" onClick={() => void rename(previewFile)}>{t('Rename')}</Button>
              </div>

              <div className="mt-3 text-xs">
                <p className="font-semibold text-muted-foreground">{t('Used in')}</p>
                {previewFile.project_name && <p>{t('Project: {{name}}', { name: previewFile.project_name })}</p>}
                {usage.map((use) => (
                  <button
                    key={use.id}
                    type="button"
                    className="block underline"
                    onClick={() => {
                      setPreviewFile(null);
                      eventBus.emit('nav:open-detail-sheet', { id: use.id });
                    }}
                  >
                    {use.title}
                  </button>
                ))}
                {!usage.length && !previewFile.project_name && <p className="text-muted-foreground">{t('Not used anywhere else.')}</p>}
              </div>

              <div className="mt-3 flex items-center gap-2 text-xs text-muted-foreground">
                <span>{formatSize(previewFile.size_bytes)}</span>
                <span>·</span>
                <span>{previewFile.mime_type}</span>
                <span>·</span>
                <span>{t('SHA-256:')}{' '}{previewFile.hash.slice(0, 12)}…</span>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
