/**
 * The stored form of a drawing, and everything between it and the editor:
 * images as files, and the one-time conversion of old drawings.
 */
import {
  convertToExcalidrawElements,
  restoreElements,
} from '@excalidraw/excalidraw';
import { convertFileSrc } from '@tauri-apps/api/core';
import type { WorkspaceHandle } from '@/core/db';
import { getFile, importFile } from '@/core/fileStore';
import { convertTldraw, type TldrawRecord } from './convert';

export interface Snapshot {
  elements: any[];
  /** Images by Excalidraw file id. The bytes are normal files. */
  files: Record<string, { hash: string; mimeType: string }>;
  appState: { viewBackgroundColor: string };
  /** `rows`: rebuilt from old rows, so arrows and images may be missing. */
  origin?: 'rows';
}

export const EMPTY: Snapshot = {
  elements: [],
  files: {},
  appState: { viewBackgroundColor: '#ffffff' },
};

export const documentOf = (snapshot: Snapshot, thumbnail_hash: string | null = null) => ({
  snapshot,
  engine: 'excalidraw',
  schema_version: 1,
  thumbnail_hash,
});

export const thumbnailOf = (data: string | null): string | null =>
  data ? ((JSON.parse(data) as { thumbnail_hash?: string | null }).thumbnail_hash ?? null) : null;

export const snapshotOf = (data: string): Snapshot => ({
  ...EMPTY,
  ...(JSON.parse(data).snapshot as Partial<Snapshot>),
});

/** Changes if, and only if, the drawing does: not on panning or selecting. */
export const signature = (elements: readonly any[], background: string): string =>
  `${background}|${elements
    .filter((e) => !e.isDeleted)
    .map((e) => `${e.id}:${e.version}`)
    .join()}`;

/** Store an image of the editor as a file of the workspace. */
export async function storeImage(
  ws: WorkspaceHandle,
  src: string,
): Promise<{ hash: string; mimeType: string }> {
  const blob = await (await fetch(src)).blob();
  const file = await importFile(ws, blob, `image.${blob.type.split('/')[1] ?? ''}`);
  return { hash: file.hash, mimeType: file.mime_type };
}

/** An image of a drawing, in the form the editor takes. */
export async function loadImage(
  ws: WorkspaceHandle,
  fileId: string,
  image: { hash: string; mimeType: string },
): Promise<any> {
  const file = await getFile(ws, image.hash);
  const blob = await (await fetch(convertFileSrc(file.local_path))).blob();
  const dataURL = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(new Blob([blob], { type: image.mimeType }));
  });
  return { id: fileId, dataURL, mimeType: image.mimeType, created: Date.now() };
}

/** Turn old records into a snapshot. Images that cannot be read are counted. */
export async function convertRecords(
  ws: WorkspaceHandle,
  records: TldrawRecord[],
): Promise<{ snapshot: Snapshot; missingImages: number }> {
  const converted = convertTldraw(records);
  let { missingImages } = converted;
  const files: Snapshot['files'] = {};
  for (const image of converted.images) {
    try {
      files[image.fileId] = await storeImage(ws, image.src);
    } catch (err) {
      console.warn('[canvas] could not convert an image:', err);
      missingImages += 1;
    }
  }
  const completed = convertToExcalidrawElements(converted.elements as any, {
    regenerateIds: false,
  });
  const elements = restoreElements(completed, null);
  return { snapshot: { ...EMPTY, elements: [...elements], files }, missingImages };
}
