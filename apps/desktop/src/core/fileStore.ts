/**
 * Files of a workspace, on every device.
 *
 * A file is stored under its SHA-256 in `files/` and listed in `local_files`.
 * Uploads and downloads go through the `file_transfers` queue, which survives a
 * restart and waits longer after each error. Large files are handled in pieces.
 */
import { t } from '@/i18n';
import { invoke } from '@tauri-apps/api/core';
import { exists, mkdir, open, remove, rename, SeekMode, writeFile } from '@tauri-apps/plugin-fs';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import {
  getCurrentProfileId,
  getCurrentWorkspaceId,
  getProfileSetting,
  openWorkspaceDB,
  setProfileSetting,
  type WorkspaceHandle,
} from './db';
import { eventBus } from './events';
import { trimSlash } from './sync/http';
import { useSyncStore } from '../store/syncStore';
import { useProfileStore } from '../store/profileStore';

export const CHUNK_SIZE = 2 * 1024 * 1024;
const AUTO_DOWNLOAD_KEY = 'files.auto_download_max_mb';
export const DEFAULT_AUTO_DOWNLOAD_MB = 10;

export interface StoredFile {
  hash: string;
  local_path: string;
  mime_type: string;
  size_bytes: number;
  created_at: string;
}

export interface Transfer {
  hash: string;
  direction: 'up' | 'down';
  state: 'pending' | 'done' | 'failed';
  server_url: string;
  attempts: number;
  next_attempt_at: string | null;
  last_error: string | null;
}

export interface Server {
  url: string;
  token: string;
}

function currentServer(): Server | null {
  const sync = useSyncStore.getState();
  if (!sync.isSyncActive || !sync.syncUrl || !sync.online || sync.readonly) return null;
  const { profiles, activeProfileId } = useProfileStore.getState();
  const enterprise = profiles.find((p) => p.id === activeProfileId)?.mode === 'enterprise';
  const token = enterprise ? sync.userToken : sync.deviceToken;
  return token ? { url: trimSlash(sync.syncUrl), token } : null;
}

async function filesDir(workspaceId: string): Promise<string> {
  const path = await invoke<string>('create_workspace_folder', {
    profileUuid: getCurrentProfileId(),
    workspaceUuid: workspaceId,
  });
  const dir = `${path}/files`;
  await mkdir(dir, { recursive: true });
  return dir;
}

const fileName = (hash: string, name: string): string => {
  const ext = /\.([a-zA-Z0-9]{1,10})$/.exec(name)?.[1];
  return ext ? `${hash}.${ext}` : hash;
};

/** The file's row, or null if its content is not on this device. */
export async function localFile(ws: WorkspaceHandle, hash: string): Promise<StoredFile | null> {
  const [row] = await ws.db.select<StoredFile[]>(
    `SELECT hash, local_path, mime_type, size_bytes, created_at FROM local_files WHERE hash = ?`,
    [hash],
  );
  return row && (await exists(row.local_path)) ? row : null;
}

async function register(ws: WorkspaceHandle, file: Omit<StoredFile, 'created_at'>): Promise<void> {
  await ws.db.execute(
    `INSERT INTO local_files (hash, local_path, mime_type, size_bytes, reference_count, created_at)
     VALUES (?, ?, ?, ?, 1, ?)
     ON CONFLICT(hash) DO UPDATE SET local_path = excluded.local_path`,
    [file.hash, file.local_path, file.mime_type, file.size_bytes, new Date().toISOString()],
  );
}

/** Copy a file into the workspace and queue its upload. Never holds all of it. */
export async function importFile(
  ws: WorkspaceHandle,
  blob: Blob,
  name: string,
): Promise<StoredFile> {
  const hasher = sha256.create();
  for (let at = 0; at < blob.size; at += CHUNK_SIZE) {
    hasher.update(new Uint8Array(await blob.slice(at, at + CHUNK_SIZE).arrayBuffer()));
  }
  const hash = bytesToHex(hasher.digest());
  let file = await localFile(ws, hash);
  if (!file) {
    const path = `${await filesDir(ws.workspaceId)}/${fileName(hash, name)}`;
    const part = `${path}.part`;
    await writeFile(part, new Uint8Array(0));
    for (let at = 0; at < blob.size; at += CHUNK_SIZE) {
      const piece = new Uint8Array(await blob.slice(at, at + CHUNK_SIZE).arrayBuffer());
      await writeFile(part, piece, { append: true });
    }
    await rename(part, path);
    const mime_type = blob.type || 'application/octet-stream';
    file = {
      hash,
      local_path: path,
      mime_type,
      size_bytes: blob.size,
      created_at: new Date().toISOString(),
    };
    await register(ws, file);
  }
  await queue(ws, hash, 'up');
  return file;
}

/** Put a transfer into the queue, or try a failed one again now. */
export async function queue(
  ws: WorkspaceHandle,
  hash: string,
  direction: Transfer['direction'],
): Promise<void> {
  await ws.db.execute(
    `INSERT INTO file_transfers (hash, direction, state, updated_at) VALUES (?, ?, 'pending', ?)
     ON CONFLICT(hash, direction) DO UPDATE SET
       state = CASE WHEN state = 'done' AND direction = 'up' THEN 'done' ELSE 'pending' END,
       next_attempt_at = NULL`,
    [hash, direction, new Date().toISOString()],
  );
}

export const listTransfers = (ws: WorkspaceHandle): Promise<Transfer[]> =>
  ws.db.select<Transfer[]>(`SELECT * FROM file_transfers`);

// ── upload ───────────────────────────────────────────────────────────────────

async function call<T>(server: Server, procedure: string, input: unknown): Promise<T> {
  const res = await fetch(`${server.url}/trpc/${procedure}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${server.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const json = (await res.json()) as { result?: { data: T }; error?: { message?: string } };
  if (!res.ok || !json.result) throw new Error(json.error?.message ?? `HTTP ${res.status}`);
  return json.result.data;
}

/** `length` bytes of a file from `position`. */
async function readAt(path: string, position: number, length: number): Promise<Uint8Array> {
  const file = await open(path, { read: true });
  try {
    await file.seek(position, SeekMode.Start);
    const out = new Uint8Array(length);
    let done = 0;
    while (done < length) {
      const read = await file.read(out.subarray(done));
      if (!read) throw new Error(t('The file is shorter than expected.'));
      done += read;
    }
    return out;
  } finally {
    await file.close();
  }
}

function base64(bytes: Uint8Array): string {
  let binary = '';
  for (let at = 0; at < bytes.length; at += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(binary);
}

async function upload(ws: WorkspaceHandle, server: Server, hash: string): Promise<void> {
  const file = await localFile(ws, hash);
  if (!file) throw new Error(t('The file is not on this device.'));
  const total = file.size_bytes;
  const chunk_count = Math.max(1, Math.ceil(total / CHUNK_SIZE));
  const session = await call<{ exists?: boolean; session_id?: string | null; received?: number[] }>(
    server,
    'upload.initChunked',
    {
      hash,
      total_size: total,
      mime_type: file.mime_type,
      chunk_count,
      chunk_size: CHUNK_SIZE,
      workspace_id: ws.workspaceId,
    },
  );
  if (session.exists) return;
  const session_id = session.session_id ?? undefined;
  const received = new Set(session.received ?? []);
  for (let i = 0; i < chunk_count; i += 1) {
    if (received.has(i)) continue;
    const piece = await readAt(
      file.local_path,
      i * CHUNK_SIZE,
      Math.min(CHUNK_SIZE, total - i * CHUNK_SIZE),
    );
    await call(server, 'upload.pushChunk', {
      hash,
      session_id,
      chunk_index: i,
      data: base64(piece),
    });
  }
  await call(server, 'upload.finalizeChunked', { hash, session_id, workspace_id: ws.workspaceId });
}

// ── download ─────────────────────────────────────────────────────────────────

interface Attachment {
  hash: string;
  name: string;
  size_bytes: number;
  mime_type: string;
}

/** Aspects that can name files. */
export const FILE_ASPECTS = ['file_attachment', 'canvas_document', 'note', 'bookmark'] as const;

interface DocNode {
  type?: string;
  attrs?: { hash?: unknown };
  content?: DocNode[];
}

/** The files one aspect names: attachment, drawing images and preview, note images, favicon. */
export function filesOf(aspectType: string, raw: Record<string, unknown>): Attachment[] {
  const data = raw as Partial<Attachment> & {
    snapshot?: { files?: Record<string, { hash?: string; mimeType?: string }> };
    thumbnail_hash?: string | null;
    favicon_hash?: string | null;
    content_json?: string;
  };
  const only = (hash: string, mime_type = 'application/octet-stream'): Attachment => ({
    hash,
    name: '',
    size_bytes: 0,
    mime_type,
  });
  if (aspectType === 'file_attachment') {
    if (!data.hash) return [];
    return [
      {
        hash: data.hash,
        name: data.name ?? '',
        size_bytes: data.size_bytes ?? 0,
        mime_type: data.mime_type ?? 'application/octet-stream',
      },
    ];
  }
  if (aspectType === 'canvas_document') {
    const images = Object.values(data.snapshot?.files ?? {}).flatMap((image) =>
      image.hash ? [only(image.hash, image.mimeType)] : [],
    );
    return data.thumbnail_hash ? [...images, only(data.thumbnail_hash, 'image/png')] : images;
  }
  if (aspectType === 'bookmark') return data.favicon_hash ? [only(data.favicon_hash)] : [];
  if (aspectType !== 'note' || !data.content_json) return [];
  const found: Attachment[] = [];
  const walk = (node: DocNode): void => {
    if (node.type === 'image' && typeof node.attrs?.hash === 'string') found.push(only(node.attrs.hash));
    node.content?.forEach(walk);
  };
  try {
    walk(JSON.parse(data.content_json) as DocNode);
  } catch {
    /* not a document */
  }
  return found;
}

/** Files named by entries of the workspace. */
async function referencedFiles(ws: WorkspaceHandle): Promise<Map<string, Attachment>> {
  const rows = await ws.db.select<{ aspect_type: string; data: string }[]>(
    `SELECT a.aspect_type AS aspect_type, a.data AS data
       FROM entity_aspects a
       INNER JOIN base_entities b ON b.id = a.entity_id AND b.deleted_at IS NULL
      WHERE a.deleted_at IS NULL AND a.aspect_type IN (${FILE_ASPECTS.map((a) => `'${a}'`).join(', ')})`,
  );
  const out = new Map<string, Attachment>();
  for (const row of rows) {
    for (const file of filesOf(row.aspect_type, JSON.parse(row.data) as Record<string, unknown>)) {
      // The attachment knows the name and the size.
      if (!out.has(file.hash) || file.name) out.set(file.hash, file);
    }
  }
  return out;
}

async function hashAt(path: string, size: number): Promise<string> {
  const hasher = sha256.create();
  for (let at = 0; at < size; at += CHUNK_SIZE) {
    hasher.update(await readAt(path, at, Math.min(CHUNK_SIZE, size - at)));
  }
  return bytesToHex(hasher.digest());
}

async function fileSize(path: string): Promise<number> {
  if (!(await exists(path))) return 0;
  const file = await open(path, { read: true });
  try {
    return (await file.stat()).size;
  } finally {
    await file.close();
  }
}

/** Download in ranges, continuing a part that is already there. */
async function download(ws: WorkspaceHandle, server: Server, hash: string): Promise<StoredFile> {
  const known = (await referencedFiles(ws)).get(hash);
  const path = `${await filesDir(ws.workspaceId)}/${fileName(hash, known?.name ?? '')}`;
  const part = `${path}.part`;
  let at = await fileSize(part);
  if (at === 0) await writeFile(part, new Uint8Array(0));

  for (;;) {
    const res = await fetch(`${server.url}/files/${hash}`, {
      headers: {
        Authorization: `Bearer ${server.token}`,
        Range: `bytes=${at}-${at + CHUNK_SIZE - 1}`,
      },
    });
    // Nothing left after what we have (also: an empty file).
    if (res.status === 416) break;
    if (res.status === 404) throw new Error(t('The server does not have this file yet.'));
    if (res.status !== 206 && res.status !== 200) throw new Error(`HTTP ${res.status}`);
    const piece = new Uint8Array(await res.arrayBuffer());
    // 200: the server sent the whole file.
    await writeFile(part, piece, { append: res.status === 206 });
    at = res.status === 206 ? at + piece.length : piece.length;
    const total = Number(res.headers.get('content-range')?.split('/')[1]);
    if (res.status === 200 || !piece.length || !(at < total)) break;
  }

  if ((await hashAt(part, at)) !== hash) {
    await remove(part);
    throw new Error(t('The downloaded file is damaged.'));
  }
  await rename(part, path);
  const file = {
    hash,
    local_path: path,
    mime_type: known?.mime_type ?? 'application/octet-stream',
    size_bytes: at,
    created_at: new Date().toISOString(),
  };
  await register(ws, file);
  return file;
}

/** The local file, downloading it first if necessary. */
export async function getFile(
  ws: WorkspaceHandle,
  hash: string,
  server: Server | null = currentServer(),
): Promise<StoredFile> {
  const local = await localFile(ws, hash);
  if (local) return local;
  if (!server) throw new Error(t('This file is only on the server, which is not reachable.'));
  const file = await download(ws, server, hash);
  await ws.db.execute(`DELETE FROM file_transfers WHERE hash = ? AND direction = 'down'`, [hash]);
  return file;
}

/** Delete the content if no entry or drawing names it any more. */
export async function removeIfUnused(ws: WorkspaceHandle, hash: string): Promise<void> {
  if ((await referencedFiles(ws)).has(hash)) return;
  const file = await localFile(ws, hash);
  if (file) await remove(file.local_path);
  await ws.db.execute(`DELETE FROM local_files WHERE hash = ?`, [hash]);
  await ws.db.execute(`DELETE FROM file_transfers WHERE hash = ?`, [hash]);
}

// ── the queue ────────────────────────────────────────────────────────────────

export async function autoDownloadMb(): Promise<number> {
  const value = Number((await getProfileSetting(AUTO_DOWNLOAD_KEY)) ?? DEFAULT_AUTO_DOWNLOAD_MB);
  return Number.isFinite(value) ? value : DEFAULT_AUTO_DOWNLOAD_MB;
}

export const setAutoDownloadMb = (mb: number): Promise<void> =>
  setProfileSetting(AUTO_DOWNLOAD_KEY, String(mb));

/** Queue what this device or the server is missing. */
async function plan(ws: WorkspaceHandle, server: Server, maxBytes: number): Promise<void> {
  const transfers = new Map((await listTransfers(ws)).map((t) => [`${t.direction}:${t.hash}`, t]));
  for (const file of (await referencedFiles(ws)).values()) {
    if (await localFile(ws, file.hash)) {
      const up = transfers.get(`up:${file.hash}`);
      if (!up) await queue(ws, file.hash, 'up');
      else if (up.state === 'done' && up.server_url !== server.url) {
        // Another server now: it does not have the file.
        await ws.db.execute(
          `UPDATE file_transfers SET state = 'pending' WHERE hash = ? AND direction = 'up'`,
          [file.hash],
        );
      }
    } else if (!transfers.has(`down:${file.hash}`) && file.size_bytes <= maxBytes) {
      await queue(ws, file.hash, 'down');
    }
  }
}

/** Do all transfers that are due. Errors are kept and tried again later. */
export async function processTransfers(
  ws: WorkspaceHandle,
  server: Server,
  maxBytes: number,
): Promise<void> {
  await plan(ws, server, maxBytes);
  const due = await ws.db.select<Transfer[]>(
    `SELECT * FROM file_transfers
      WHERE state <> 'done' AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
      ORDER BY direction DESC, updated_at`,
    [new Date().toISOString()],
  );
  for (const t of due) {
    try {
      if (t.direction === 'up') await upload(ws, server, t.hash);
      else await getFile(ws, t.hash, server);
      await ws.db.execute(
        `UPDATE file_transfers SET state = 'done', server_url = ?, last_error = NULL, updated_at = ?
          WHERE hash = ? AND direction = ?`,
        [server.url, new Date().toISOString(), t.hash, t.direction],
      );
    } catch (err) {
      const wait = Math.min(5_000 * 2 ** t.attempts, 60 * 60 * 1000);
      await ws.db.execute(
        `UPDATE file_transfers SET state = 'failed', attempts = attempts + 1,
                next_attempt_at = ?, last_error = ?, updated_at = ?
          WHERE hash = ? AND direction = ?`,
        [
          new Date(Date.now() + wait).toISOString(),
          err instanceof Error ? err.message : String(err),
          new Date().toISOString(),
          t.hash,
          t.direction,
        ],
      );
    }
    eventBus.emit('files:changed', undefined);
  }
}

let running = false;
let again = false;

/** Work on the queue of the open workspace. */
export async function syncFiles(): Promise<void> {
  if (running) {
    again = true;
    return;
  }
  running = true;
  try {
    do {
      again = false;
      const server = currentServer();
      const workspaceId = getCurrentWorkspaceId();
      if (!server || !workspaceId) return;
      const ws = await openWorkspaceDB(workspaceId);
      await processTransfers(ws, server, (await autoDownloadMb()) * 1024 * 1024);
    } while (again);
  } catch (err) {
    // For example a profile switch in the middle of it.
    console.warn('[files] transfers:', err);
  } finally {
    running = false;
  }
}

/** Run the queue after each sync and every minute. Returns a stop function. */
export function startFileTransfers(): () => void {
  const run = (): void => void syncFiles();
  eventBus.on('sync:complete', run);
  const timer = setInterval(run, 60_000);
  return () => {
    eventBus.off('sync:complete', run);
    clearInterval(timer);
  };
}
