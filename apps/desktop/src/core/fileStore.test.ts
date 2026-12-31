// @vitest-environment node
import { createHash, randomBytes } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** The disk. */
const disk = vi.hoisted(() => new Map<string, Uint8Array>());

vi.mock('@tauri-apps/plugin-fs', () => ({
  SeekMode: { Start: 0 },
  mkdir: async () => {},
  exists: async (path: string) => disk.has(path),
  remove: async (path: string) => void disk.delete(path),
  rename: async (from: string, to: string) => {
    disk.set(to, disk.get(from)!);
    disk.delete(from);
  },
  writeFile: async (path: string, data: Uint8Array, options?: { append?: boolean }) => {
    const before = options?.append ? (disk.get(path) ?? new Uint8Array()) : new Uint8Array();
    disk.set(path, new Uint8Array([...before, ...data]));
  },
  open: async (path: string) => {
    let at = 0;
    return {
      seek: async (position: number) => void (at = position),
      read: async (into: Uint8Array) => {
        const piece = disk.get(path)!.subarray(at, at + into.length);
        into.set(piece);
        at += piece.length;
        return piece.length || null;
      },
      stat: async () => ({ size: disk.get(path)!.length }),
      close: async () => {},
    };
  },
}));

const server = { url: 'http://server', token: 't' };

async function openWorkspace() {
  vi.resetModules();
  const db = await import('@/core/db');
  await db.loadProfileDB(crypto.randomUUID());
  const workspaceId = crypto.randomUUID();
  await db.loadWorkspaceDB(workspaceId);
  return {
    ws: await db.openWorkspaceDB(workspaceId),
    store: await import('@/core/entityStore'),
    files: await import('@/core/fileStore'),
  };
}

const content = new Uint8Array(randomBytes(3 * 1024 * 1024));
const hash = createHash('sha256').update(content).digest('hex');

/** The server's side of `GET /files/:hash`. */
function serve(data: Uint8Array) {
  return async (_url: string, init: { headers: Record<string, string> }) => {
    const [, from, to] = /bytes=(\d+)-(\d+)/.exec(init.headers['Range']!)!.map(Number);
    if (from! >= data.length) return new Response(null, { status: 416 });
    const piece = data.subarray(from, to! + 1);
    return new Response(new Uint8Array(piece), {
      status: 206,
      headers: { 'Content-Range': `bytes ${from}-${from! + piece.length - 1}/${data.length}` },
    });
  };
}

describe('file store', () => {
  let t: Awaited<ReturnType<typeof openWorkspace>>;
  beforeEach(async () => {
    disk.clear();
    vi.unstubAllGlobals();
    t = await openWorkspace();
  });

  const attach = () =>
    t.store.createEntity({
      core: { title: 'a.bin' },
      aspects: [
        {
          aspect_type: 'file_attachment',
          data: { hash, name: 'a.bin', size_bytes: content.length },
        },
      ],
    });

  it('imports in pieces under the SHA-256 of the content', async () => {
    const file = await t.files.importFile(t.ws, new Blob([content]), 'a.bin');
    expect(file.hash).toBe(hash);
    expect(Buffer.from(disk.get(file.local_path)!).equals(Buffer.from(content))).toBe(true);
    expect((await t.files.listTransfers(t.ws)).map((x) => [x.direction, x.state])).toEqual([
      ['up', 'pending'],
    ]);
  });

  it('downloads a missing file, continuing a part, and checks it', async () => {
    await attach();
    const fetch = vi.fn(serve(content));
    vi.stubGlobal('fetch', fetch);
    const file = await t.files.getFile(t.ws, hash, server);
    expect(Buffer.from(disk.get(file.local_path)!).equals(Buffer.from(content))).toBe(true);

    disk.clear();
    disk.set(`${file.local_path}.part`, content.slice(0, 1000));
    fetch.mockClear();
    await t.files.getFile(t.ws, hash, server);
    expect(fetch.mock.calls[0]![1].headers['Range']).toMatch(/^bytes=1000-/);
  });

  it('refuses damaged content', async () => {
    await attach();
    vi.stubGlobal('fetch', serve(content.slice(1)));
    await expect(t.files.getFile(t.ws, hash, server)).rejects.toThrow('damaged');
    expect([...disk.keys()]).toEqual([]);
  });

  it('keeps a failed upload and tries it again later', async () => {
    await t.files.importFile(t.ws, new Blob([content]), 'a.bin');
    await attach();
    vi.stubGlobal('fetch', async () => {
      throw new Error('offline');
    });
    await t.files.processTransfers(t.ws, server, 0);
    const [failed] = await t.files.listTransfers(t.ws);
    expect(failed).toMatchObject({ state: 'failed', attempts: 1, last_error: 'offline' });
    expect(Date.parse(failed!.next_attempt_at!)).toBeGreaterThan(Date.now());

    // The server has it already.
    vi.stubGlobal('fetch', async () => Response.json({ result: { data: { exists: true } } }));
    await t.ws.db.execute(`UPDATE file_transfers SET next_attempt_at = NULL`);
    await t.files.processTransfers(t.ws, server, 0);
    expect(await t.files.listTransfers(t.ws)).toMatchObject([
      { state: 'done', server_url: server.url },
    ]);
  });
});
