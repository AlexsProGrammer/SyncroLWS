/**
 * FileManagerView — Browse, upload, preview workspace files.
 *
 * Every `file_attachment` entry is listed, also those whose content is only on
 * the server. `core/fileStore.ts` stores and transfers the content.
 */
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { convertFileSrc } from '@tauri-apps/api/core';
import { getCurrentWorkspaceId, openWorkspaceDB, type WorkspaceHandle } from '@/core/db';
import { eventBus } from '@/core/events';
import { useEntityEvents } from '@/ui/hooks/useEntityEvents';
import { createEntity, softDeleteEntity, listByAspect } from '@/core/entityStore';
import {
  autoDownloadMb,
  getFile,
  importFile,
  listTransfers,
  localFile,
  queue,
  removeIfUnused,
  setAutoDownloadMb,
  syncFiles,
} from '@/core/fileStore';
import type { FileAttachmentAspectData } from '@syncrohws/shared-types';
import { Button } from '@/ui/components/button';
import { Badge } from '@/ui/components/badge';
import { Input } from '@/ui/components/input';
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
  project_id: string | null;
  project_name?: string;
  state: FileState;
  error: string | null;
}

const STATE_LABELS: Record<FileState, string> = {
  local: 'On this device',
  server: 'Only on the server',
  uploading: 'Waiting for upload',
  failed: 'Failed',
};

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

function getFileIcon(mime: string): string {
  if (mime.startsWith('image/')) return '🖼️';
  if (mime.startsWith('video/')) return '🎬';
  if (mime.startsWith('audio/')) return '🎵';
  if (mime === 'application/pdf') return '📄';
  if (mime.startsWith('text/')) return '📝';
  if (mime.includes('zip') || mime.includes('tar') || mime.includes('gzip')) return '📦';
  if (mime.includes('json') || mime.includes('xml')) return '⚙️';
  return '📎';
}

function isPreviewable(mime: string): boolean {
  return (
    mime.startsWith('image/') ||
    mime === 'application/pdf' ||
    mime.startsWith('text/') ||
    mime === 'text/markdown'
  );
}

// ── Component ─────────────────────────────────────────────────────────────────

export function FileManagerView({ toolInstanceId: _toolInstanceId }: { toolInstanceId?: string }): React.ReactElement {
  const [files, setFiles] = useState<FileItem[]>([]);
  const [search, setSearch] = useState('');
  const [viewMode, setViewMode] = useState<ViewMode>('grid');
  const [dragOver, setDragOver] = useState(false);
  const [previewFile, setPreviewFile] = useState<FileItem | null>(null);
  const [previewContent, setPreviewContent] = useState<string | null>(null);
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
          (t) => t.hash === hash && t.direction === (local ? 'up' : 'down'),
        );
        const failed = transfer?.state === 'failed';
        items.push({
          hash,
          local_path: local?.local_path ?? '',
          mime_type: data.mime_type ?? 'application/octet-stream',
          size_bytes: data.size_bytes ?? 0,
          created_at: core.created_at,
          name: data.name || core.title || 'Untitled',
          entity_id: core.id,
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
      console.error('[file-manager] load failed:', err);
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
          console.error(`[file-manager] import failed for ${file.name}:`, err);
          eventBus.emit('notification:show', {
            title: 'Import failed',
            body: `Could not import ${file.name}`,
            type: 'error',
          });
        }
      }

      if (successCount > 0) {
        eventBus.emit('notification:show', {
          title: 'Import complete',
          body: `${successCount} file(s) imported`,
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

  const deleteFile = useCallback(
    async (item: FileItem) => {
      try {
        const ws = await workspace();
        if (!ws) return;
        // Soft-delete the entity (cascades to its aspects).
        await softDeleteEntity(item.entity_id);
        await removeIfUnused(ws, item.hash);
        void loadFiles();
      } catch (err) {
        console.error('[file-manager] delete failed:', err);
      }
    },
    [loadFiles],
  );

  // ── Preview ───────────────────────────────────────────────────────────────

  const openPreview = useCallback(async (item: FileItem) => {
    setPreviewFile(item);
    setPreviewContent(null);

    if (item.mime_type.startsWith('text/') || item.mime_type === 'application/json') {
      try {
        const { readTextFile } = await import('@tauri-apps/plugin-fs');
        const text = await readTextFile(item.local_path);
        setPreviewContent(text.slice(0, 50000)); // Cap at 50k chars
      } catch {
        setPreviewContent('(Could not read file)');
      }
    }
  }, []);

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
        eventBus.emit('notification:show', {
          title: 'Download failed',
          body: err instanceof Error ? err.message : String(err),
          type: 'error',
        });
      }
      void loadFiles();
    },
    [loadFiles],
  );

  const open = (item: FileItem): void => {
    if (!item.local_path || item.state === 'failed') void fetchFile(item);
    else if (isPreviewable(item.mime_type)) void openPreview(item);
  };

  // ── Filtered list ─────────────────────────────────────────────────────────

  const filtered = search
    ? files.filter(
        (f) =>
          f.name.toLowerCase().includes(search.toLowerCase()) ||
          f.mime_type.toLowerCase().includes(search.toLowerCase()),
      )
    : files;

  // ── Stats ─────────────────────────────────────────────────────────────────

  const totalSize = files.reduce((acc, f) => acc + f.size_bytes, 0);

  return (
    <div
      className="flex flex-1 flex-col overflow-hidden p-4"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* ── Toolbar ────────────────────────────────────────────────── */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Input
            placeholder="Search files…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="h-8 w-56 text-xs"
          />
          <span className="text-xs text-muted-foreground">
            {files.length} files · {formatSize(totalSize)}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <label className="flex items-center gap-1 text-xs text-muted-foreground">
            Download automatically up to
            <select
              value={autoMb ?? 10}
              onChange={(e) => {
                const mb = Number(e.target.value);
                setAutoMb(mb);
                void setAutoDownloadMb(mb).then(syncFiles);
              }}
              className="h-8 rounded-md border border-border bg-background px-1 text-xs"
            >
              <option value={0}>nothing</option>
              <option value={10}>10 MB</option>
              <option value={100}>100 MB</option>
              <option value={1024}>1 GB</option>
            </select>
          </label>

          {/* View toggle */}
          <div className="flex items-center gap-0.5 rounded-md border border-border p-0.5">
            <button
              onClick={() => setViewMode('grid')}
              className={`rounded p-1 ${viewMode === 'grid' ? 'bg-accent text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
            >
              <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                <rect x="3" y="3" width="7" height="7" />
                <rect x="14" y="3" width="7" height="7" />
                <rect x="3" y="14" width="7" height="7" />
                <rect x="14" y="14" width="7" height="7" />
              </svg>
            </button>
            <button
              onClick={() => setViewMode('list')}
              className={`rounded p-1 ${viewMode === 'list' ? 'bg-accent text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
            >
              <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                <line x1="8" y1="6" x2="21" y2="6" />
                <line x1="8" y1="12" x2="21" y2="12" />
                <line x1="8" y1="18" x2="21" y2="18" />
                <line x1="3" y1="6" x2="3.01" y2="6" />
                <line x1="3" y1="12" x2="3.01" y2="12" />
                <line x1="3" y1="18" x2="3.01" y2="18" />
              </svg>
            </button>
          </div>

          {/* Upload button */}
          <input
            ref={inputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files) void uploadFiles(e.target.files);
              e.target.value = '';
            }}
          />
          <Button size="sm" onClick={() => inputRef.current?.click()} className="h-8">
            <svg className="mr-1.5 h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="17 8 12 3 7 8" />
              <line x1="12" y1="3" x2="12" y2="15" />
            </svg>
            Upload
          </Button>
        </div>
      </div>

      {/* ── Drop zone overlay ──────────────────────────────────────── */}
      {dragOver && (
        <div className="pointer-events-none absolute inset-0 z-50 flex items-center justify-center rounded-xl border-2 border-dashed border-primary bg-primary/5">
          <div className="text-center">
            <svg className="mx-auto mb-2 h-12 w-12 text-primary" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5}>
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="17 8 12 3 7 8" />
              <line x1="12" y1="3" x2="12" y2="15" />
            </svg>
            <p className="text-sm font-medium text-primary">Drop files here</p>
          </div>
        </div>
      )}

      {/* ── File list ──────────────────────────────────────────────── */}
      <div className="flex min-h-0 flex-1 flex-col">
        {filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 py-16">
            <svg className="h-12 w-12 text-muted-foreground/40" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5}>
              <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
            </svg>
            <p className="text-sm text-muted-foreground">
              {search ? 'No files match your search' : 'No files yet — upload or drag & drop files here'}
            </p>
          </div>
        ) : viewMode === 'grid' ? (
          <VirtualList key="grid" items={filtered} rowHeight={176} minColumnWidth={160} getKey={(f) => f.entity_id} className="min-h-0 flex-1">
            {(f) => (
              <div
                className="group relative flex h-[168px] flex-col items-center gap-2 rounded-lg border border-border bg-card p-3 transition-colors hover:border-primary/30 cursor-pointer"
                onClick={() => open(f)}
              >
                {f.mime_type.startsWith('image/') && f.local_path ? (
                  <img
                    src={convertFileSrc(f.local_path)}
                    alt={f.name}
                    className="h-20 w-full rounded object-cover"
                    loading="lazy"
                  />
                ) : (
                  <span className="text-3xl">{getFileIcon(f.mime_type)}</span>
                )}
                <p className="w-full truncate text-center text-xs font-medium text-foreground">
                  {f.name}
                </p>
                <p className="text-[10px] text-muted-foreground">{formatSize(f.size_bytes)}</p>
                <ProjectChip entityId={f.entity_id} projectId={f.project_id} name={f.project_name} />
                <p
                  className={`text-[10px] ${f.state === 'failed' ? 'text-destructive' : 'text-muted-foreground'}`}
                  title={f.error ?? undefined}
                >
                  {STATE_LABELS[f.state]}
                </p>

                {/* Delete button */}
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    void deleteFile(f);
                  }}
                  className="absolute right-1.5 top-1.5 rounded p-0.5 text-muted-foreground opacity-0 transition-opacity hover:bg-destructive/10 hover:text-destructive group-hover:opacity-100"
                >
                  <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              </div>
            )}
          </VirtualList>
        ) : (
          <VirtualList key="list" items={filtered} rowHeight={52} getKey={(f) => f.entity_id} className="min-h-0 flex-1">
            {(f) => (
              <div
                className="group flex h-12 items-center gap-3 rounded-lg border border-border bg-card px-3 py-2 text-sm transition-colors hover:border-primary/30 cursor-pointer"
                onClick={() => open(f)}
              >
                <span className="text-lg">{getFileIcon(f.mime_type)}</span>
                <div className="flex-1 overflow-hidden">
                  <p className="truncate font-medium text-foreground">{f.name}</p>
                  <p className="text-xs text-muted-foreground">{f.mime_type}</p>
                </div>
                <span
                  className={`text-xs ${f.state === 'failed' ? 'text-destructive' : 'text-muted-foreground'}`}
                  title={f.error ?? undefined}
                >
                  {STATE_LABELS[f.state]}
                </span>
                <ProjectChip entityId={f.entity_id} projectId={f.project_id} name={f.project_name} />
                <Badge variant="outline" className="text-[10px]">{formatSize(f.size_bytes)}</Badge>
                <span className="text-xs text-muted-foreground">
                  {new Date(f.created_at).toLocaleDateString()}
                </span>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    void deleteFile(f);
                  }}
                  className="rounded p-1 text-muted-foreground opacity-0 transition-opacity hover:bg-destructive/10 hover:text-destructive group-hover:opacity-100"
                >
                  <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                    <polyline points="3 6 5 6 21 6" />
                    <path d="M19 6l-2 14a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2L5 6" />
                  </svg>
                </button>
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
              {previewFile.mime_type.startsWith('image/') && (
                <img
                  src={convertFileSrc(previewFile.local_path)}
                  alt={previewFile.name}
                  className="max-h-[60vh] w-full rounded-lg object-contain"
                />
              )}
              {(previewFile.mime_type.startsWith('text/') ||
                previewFile.mime_type === 'application/json') && (
                <pre className="max-h-[60vh] overflow-auto rounded-lg bg-muted p-4 text-xs text-foreground">
                  {previewContent ?? 'Loading…'}
                </pre>
              )}
              {previewFile.mime_type === 'application/pdf' && (
                <p className="py-8 text-center text-sm text-muted-foreground">
                  PDF preview not available in desktop mode — file saved at {previewFile.local_path}
                </p>
              )}

              <div className="mt-3 flex items-center gap-2 text-xs text-muted-foreground">
                <span>{formatSize(previewFile.size_bytes)}</span>
                <span>·</span>
                <span>{previewFile.mime_type}</span>
                <span>·</span>
                <span>SHA-256: {previewFile.hash.slice(0, 12)}…</span>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
