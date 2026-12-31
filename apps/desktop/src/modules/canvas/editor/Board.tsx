/**
 * CanvasView — the drawing board (Excalidraw, MIT).
 *
 * Each canvas is one `canvas_document` entry, loaded from SQLite when it opens
 * and saved one second after the last change and when leaving. Images are
 * normal files, so they reach other devices. No external requests: fonts are
 * copied into the app (`vite.config.ts`).
 */
import { reportError } from '@/core/feedback';
import { t } from '@/i18n';
import { usePrefs } from '@/store/prefsStore';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Excalidraw, CaptureUpdateAction, exportToBlob } from '@excalidraw/excalidraw';
import '@excalidraw/excalidraw/index.css';
import { getCurrentWorkspaceId, openWorkspaceDB, type WorkspaceHandle } from '@/core/db';
import { importFile, removeIfUnused } from '@/core/fileStore';
import { loadCanvasDocument, saveCanvasDocument } from '@/core/entityStore';
import { eventBus } from '@/core/events';
import { writeMeta, readMeta } from '@/core/sync/context';
import {
  convertRecords,
  documentOf,
  EMPTY,
  loadImage,
  signature,
  snapshotOf,
  storeImage,
  thumbnailOf,
  type Snapshot,
} from '../document';
import { hasShapes, readIndexedDb, readShapeRows } from '../legacy';

const SAVE_DELAY_MS = 1_000;

interface CanvasViewProps {
  /** Tool-instance id — one drawing per canvas. */
  toolInstanceId?: string;
}

interface Board {
  ws: WorkspaceHandle;
  instance: string;
  title: string;
  /** The stored JSON the editor shows, or null if nothing is stored. */
  base: string | null;
  snapshot: Snapshot;
}

function notify(body: string, type: 'info' | 'error' = 'info'): void {
  eventBus.emit('notification:show', { title: t('Canvas'), body, type });
}

async function canvasTitle(ws: WorkspaceHandle, instance: string): Promise<string> {
  const [tool] = await ws.db.select<{ name: string }[]>(
    `SELECT name FROM workspace_tools WHERE id = ?`,
    [instance],
  );
  return tool?.name || 'Canvas';
}

/** Load a canvas, converting the old drawing the first time. */
async function openBoard(toolInstanceId: string | undefined): Promise<Board> {
  const workspaceId = getCurrentWorkspaceId();
  if (!workspaceId) throw new Error(t('No workspace is open.'));
  const ws = await openWorkspaceDB(workspaceId);
  const instance = toolInstanceId ?? workspaceId;
  const title = await canvasTitle(ws, instance);
  const stored = await loadCanvasDocument(ws, instance);
  const board = { ws, instance, title };

  const marker = `canvas_converted:${instance}`;
  const done = (await readMeta(ws, marker)) !== null;
  const local = done ? [] : await readIndexedDb(toolInstanceId);
  const rows = await readShapeRows(ws, instance);
  const current = stored ? snapshotOf(stored.data) : null;

  // This device's own copy is complete; rows are only the fallback.
  const useLocal = hasShapes(local);
  const useRows = !useLocal && !current && hasShapes(rows);
  if (!useLocal && !useRows) {
    if (rows.length > 0 && current && !current.origin) {
      // Left over from a device with an older version.
      const data = await saveCanvasDocument(ws, {
        toolInstanceId: instance,
        title,
        document: documentOf(current),
        removeShapes: true,
      });
      return { ...board, base: data, snapshot: current };
    }
    return { ...board, base: stored?.data ?? null, snapshot: current ?? EMPTY };
  }

  const { snapshot, missingImages } = await convertRecords(ws, useLocal ? local : rows);
  if (useRows) snapshot.origin = 'rows';
  const data = await saveCanvasDocument(ws, {
    toolInstanceId: instance,
    title,
    document: documentOf(snapshot),
    // Another device's drawing that differs from ours: the user chooses.
    base: current && !current.origin ? null : undefined,
    removeShapes: true,
  });
  await ws.batch([writeMeta(marker, new Date().toISOString())]);
  if (useRows) notify(t('This drawing was rebuilt. Arrows and images may be missing.'));
  else if (missingImages > 0) notify(`${missingImages} image(s) could not be converted.`, 'error');
  return { ...board, base: data, snapshot };
}

function Editor({ board }: { board: Board }): React.ReactElement {
  const [api, setApi] = useState<any>(null);
  const { ws, instance } = board;
  const base = useRef(board.base);
  const saved = useRef('');
  const pending = useRef<{ elements: readonly any[]; background: string; files: any } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const images = useRef<Snapshot['files']>({ ...board.snapshot.files });
  const chain = useRef(Promise.resolve());
  const thumbnail = useRef(thumbnailOf(board.base));
  /** The drawing as last saved, if the preview does not show it yet. */
  const unpictured = useRef<{ snapshot: Snapshot; files: any } | null>(null);

  const flush = useCallback((): void => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const change = pending.current;
    if (!change) return;
    pending.current = null;
    // One save after the other: each builds on the one before.
    chain.current = chain.current.then(async () => {
      try {
        const elements = change.elements.filter((e) => !e.isDeleted);
        const files: Snapshot['files'] = {};
        for (const element of elements) {
          const id = element.fileId as string | undefined;
          if (!id) continue;
          if (!images.current[id] && change.files[id]) {
            images.current[id] = await storeImage(ws, change.files[id].dataURL);
          }
          if (images.current[id]) files[id] = images.current[id]!;
        }
        const snapshot: Snapshot = {
          elements,
          files,
          appState: { viewBackgroundColor: change.background },
        };
        base.current = await saveCanvasDocument(ws, {
          toolInstanceId: instance,
          title: board.title,
          document: documentOf(snapshot, thumbnail.current),
          base: base.current,
        });
        unpictured.current = { snapshot, files: change.files };
      } catch (err) {
        reportError(t('The drawing was not saved. Draw something or reopen it to try again.'), err);
        notify(t("The drawing couldn't be saved. Please try again."), 'error');
      }
    });
  }, [ws, instance, board.title]);

  // The preview is drawn once on leaving, not after every change.
  const picture = useCallback((): void => {
    chain.current = chain.current.then(async () => {
      const last = unpictured.current;
      if (!last) return;
      unpictured.current = null;
      try {
        let next: string | null = null;
        if (last.snapshot.elements.length) {
          const blob = await exportToBlob({
            elements: last.snapshot.elements,
            files: last.files,
            appState: { ...last.snapshot.appState, exportBackground: true },
            maxWidthOrHeight: 320,
            mimeType: 'image/png',
          });
          next = (await importFile(ws, blob, 'preview.png')).hash;
        }
        const old = thumbnail.current;
        if (next === old) return;
        thumbnail.current = next;
        base.current = await saveCanvasDocument(ws, {
          toolInstanceId: instance,
          title: board.title,
          document: documentOf(last.snapshot, next),
          base: base.current,
        });
        if (old) await removeIfUnused(ws, old);
        eventBus.emit('files:changed', undefined);
      } catch (err) {
        // The drawing is saved; only its preview is missing.
        console.warn('[canvas] no preview:', err);
      }
    });
  }, [ws, instance, board.title]);

  // Save when leaving the canvas or closing the window.
  useEffect(() => {
    window.addEventListener('beforeunload', flush);
    return () => {
      window.removeEventListener('beforeunload', flush);
      flush();
      picture();
    };
  }, [flush, picture]);

  const showImages = useCallback(
    async (editor: any, files: Snapshot['files']): Promise<void> => {
      for (const [fileId, image] of Object.entries(files)) {
        try {
          editor.addFiles([await loadImage(ws, fileId, image)]);
        } catch (err) {
          console.warn('[canvas] image not available yet:', err);
        }
      }
    },
    [ws],
  );

  useEffect(() => {
    if (!api) return;
    // Once the editor knows its size.
    const timer = setTimeout(() => {
      api.scrollToContent(board.snapshot.elements, { fitToContent: true });
    }, 100);
    void showImages(api, board.snapshot.files);
    return () => clearTimeout(timer);
  }, [api, board, showImages]);

  // Changes from another device: show them unless something is unsaved here.
  useEffect(() => {
    if (!api) return;
    const reload = async (): Promise<void> => {
      await chain.current;
      const stored = await loadCanvasDocument(ws, instance);
      if (!stored || stored.data === base.current || pending.current) return;
      const next = snapshotOf(stored.data);
      base.current = stored.data;
      thumbnail.current = thumbnailOf(stored.data);
      unpictured.current = null;
      images.current = { ...next.files };
      saved.current = signature(next.elements, next.appState.viewBackgroundColor);
      api.updateScene({
        elements: next.elements,
        appState: next.appState,
        captureUpdate: CaptureUpdateAction.NEVER,
      });
      await showImages(api, next.files);
    };
    eventBus.on('sync:applied', reload);
    return () => eventBus.off('sync:applied', reload);
  }, [api, ws, instance, showImages]);

  const onChange = useCallback(
    (elements: readonly any[], appState: any, files: any): void => {
      const next = signature(elements, appState.viewBackgroundColor);
      // The first call only reports what was loaded.
      if (!saved.current) {
        saved.current = next;
        return;
      }
      if (next === saved.current) return;
      saved.current = next;
      pending.current = { elements, background: appState.viewBackgroundColor, files };
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(flush, SAVE_DELAY_MS);
    },
    [flush],
  );

  return (
    <Excalidraw
      langCode={usePrefs.getState().language === 'de' ? 'de-DE' : 'en'}
      excalidrawAPI={setApi}
      initialData={{
        elements: board.snapshot.elements,
        appState: board.snapshot.appState,
      }}
      onChange={onChange}
      validateEmbeddable={false}
      UIOptions={{ canvasActions: { loadScene: false, saveToActiveFile: false } }}
    />
  );
}

export function CanvasBoard({ toolInstanceId }: CanvasViewProps): React.ReactElement {
  const [board, setBoard] = useState<Board | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [workspace, setWorkspace] = useState(getCurrentWorkspaceId);

  useEffect(() => {
    const changed = (): void => setWorkspace(getCurrentWorkspaceId());
    eventBus.on('workspace:switched', changed);
    return () => eventBus.off('workspace:switched', changed);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setBoard(null);
    setError(null);
    openBoard(toolInstanceId).then(
      (next) => !cancelled && setBoard(next),
      (err: unknown) => {
        reportError(t('The drawing could not be opened'), err);
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [toolInstanceId, workspace]);

  if (error) return <p className="p-4 text-sm text-destructive">{error}</p>;
  if (!board) return <p className="p-4 text-sm text-muted-foreground">{t('Loading…')}</p>;
  return (
    <div className="h-full w-full">
      <Editor key={`${board.ws.workspaceId}:${board.instance}`} board={board} />
    </div>
  );
}
