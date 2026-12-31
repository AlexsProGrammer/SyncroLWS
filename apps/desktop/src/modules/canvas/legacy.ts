/** Where drawings were before 0.9.0: IndexedDB of this device, and `canvas_shape` rows. */
import type { WorkspaceHandle } from '@/core/db';
import type { TldrawRecord } from './convert';

/**
 * The records of the old canvas on this device, or none. Only reads: the
 * database stays as it is for one more release.
 */
export function readIndexedDb(toolInstanceId: string | undefined): Promise<TldrawRecord[]> {
  const name = `TLDRAW_DOCUMENT_v2canvas-${toolInstanceId ?? 'default'}`;
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name);
    // It did not exist: do not create it.
    request.onupgradeneeded = () => request.transaction?.abort();
    request.onerror = () =>
      request.error?.name === 'AbortError' ? resolve([]) : reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('records')) {
        db.close();
        resolve([]);
        return;
      }
      const all = db.transaction('records', 'readonly').objectStore('records').getAll();
      all.onsuccess = () => {
        db.close();
        resolve(all.result as TldrawRecord[]);
      };
      all.onerror = () => {
        db.close();
        reject(all.error);
      };
    };
  });
}

export async function readShapeRows(
  ws: WorkspaceHandle,
  toolInstanceId: string,
): Promise<TldrawRecord[]> {
  const rows = await ws.db.select<{ data: string }[]>(
    `SELECT data FROM entity_aspects
      WHERE aspect_type = 'canvas_shape' AND tool_instance_id = ? AND deleted_at IS NULL`,
    [toolInstanceId],
  );
  return rows.flatMap((row) => {
    try {
      return [{ ...(JSON.parse(row.data) as TldrawRecord), typeName: 'shape' }];
    } catch {
      return [];
    }
  });
}

export const hasShapes = (records: TldrawRecord[]): boolean =>
  records.some((r) => r.typeName === 'shape');
