/** Plan 06: chunked uploads, downloads and portal entries. */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDevice, createUser, createWorkspace, startServer, trpc } from './helpers';
import { richTextToHtml } from '../src/portal-richtext';
import { cleanUpUploads } from '../src/uploads';

const stored = new Map<string, Buffer>();
vi.mock('../src/storage', () => ({
  objectKey: (hash: string) => `files/${hash}`,
  minioPath: (hash: string) => `test/files/${hash}`,
  ensureBucket: async () => {},
  putFile: async (hash: string, data: Buffer | Readable) => {
    const parts: Buffer[] = [];
    if (Buffer.isBuffer(data)) parts.push(data);
    else for await (const part of data) parts.push(part as Buffer);
    stored.set(hash, Buffer.concat(parts));
  },
  readFileStream: async (hash: string, range?: { start: number; end: number }) => {
    const data = stored.get(hash)!;
    return Readable.from([range ? data.subarray(range.start, range.end + 1) : data]);
  },
  removeFile: async (hash: string) => void stored.delete(hash),
}));

let server: Awaited<ReturnType<typeof startServer>>;
beforeAll(async () => {
  server = await startServer();
});
afterAll(async () => {
  await server.close();
});

const CHUNK = 1024;
const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex');

function uploader(token: string, data: Buffer, workspace_id: string = randomUUID()) {
  const hash = sha(data);
  const chunk_count = Math.max(1, Math.ceil(data.length / CHUNK));
  const call = (procedure: string, input: object) =>
    trpc(server.url, `upload.${procedure}`, { hash, ...input }, { token });
  return {
    hash,
    init: () =>
      call('initChunked', {
        total_size: data.length,
        mime_type: 'application/octet-stream',
        chunk_count,
        chunk_size: CHUNK,
        workspace_id,
      }),
    push: (i: number, session_id: string, piece = data.subarray(i * CHUNK, (i + 1) * CHUNK)) =>
      call('pushChunk', { session_id, chunk_index: i, data: piece.toString('base64') }),
    finalize: (session_id: string) => call('finalizeChunked', { session_id, workspace_id }),
  };
}

const download = (hash: string, token: string, range?: string) =>
  fetch(`${server.url}/files/${hash}`, {
    headers: { Authorization: `Bearer ${token}`, ...(range ? { Range: range } : {}) },
  });

describe('chunked upload', () => {
  it('gives the right file for pieces in any order, repeated and after a restart', async () => {
    const user = await createUser();
    const device = await createDevice(user.id);
    const data = randomBytes(CHUNK * 3 + 17);
    const up = uploader(device.token, data);

    const { session_id } = (await up.init()).data;
    expect((await up.push(2, session_id)).status).toBe(200);
    expect((await up.push(0, session_id)).status).toBe(200);
    expect((await up.push(0, session_id)).status).toBe(200);
    // Not complete yet: refused, but nothing is lost.
    expect((await up.finalize(session_id)).status).toBe(400);

    const resumed = (await up.init()).data;
    expect(resumed.session_id).toBe(session_id);
    expect([...resumed.received].sort()).toEqual([0, 2]);
    await up.push(3, session_id);
    await up.push(1, session_id);
    expect((await up.finalize(session_id)).status).toBe(200);
    expect(stored.get(up.hash)).toEqual(data);
  });

  it('refuses wrong sizes, wrong content and foreign sessions', async () => {
    const user = await createUser();
    const device = await createDevice(user.id);
    const other = await createDevice((await createUser()).id);
    const data = randomBytes(CHUNK + 5);
    const up = uploader(device.token, data);
    const { session_id } = (await up.init()).data;

    expect((await up.push(0, session_id, data.subarray(0, 10))).status).toBe(400);
    expect((await up.push(2, session_id)).status).toBe(400);
    expect((await uploader(other.token, data).push(0, session_id)).status).toBe(400);

    await up.push(0, session_id, randomBytes(CHUNK));
    await up.push(1, session_id);
    expect((await up.finalize(session_id)).status).toBe(400);
    expect(stored.has(up.hash)).toBe(false);
  });

  it('refuses a file over the size limit and forgets old sessions', async () => {
    const user = await createUser();
    const device = await createDevice(user.id);
    const huge = await trpc(
      server.url,
      'upload.initChunked',
      {
        hash: 'a'.repeat(64),
        total_size: 2 ** 31,
        mime_type: 'a/b',
        chunk_count: 1024,
      },
      { token: device.token },
    );
    expect(huge.status).toBe(413);

    const up = uploader(device.token, randomBytes(10));
    const { session_id } = (await up.init()).data;
    await cleanUpUploads(Date.now() + 25 * 60 * 60 * 1000);
    expect((await up.push(0, session_id)).status).toBe(400);
  });
});

describe('download', () => {
  it('serves the file, and parts of it, only to those who hold it', async () => {
    const user = await createUser();
    const first = await createDevice(user.id);
    const second = await createDevice(user.id, first.profileId);
    const stranger = await createDevice((await createUser()).id);
    const data = randomBytes(300);
    const up = uploader(first.token, data);
    const { session_id } = (await up.init()).data;
    await up.push(0, session_id);
    await up.finalize(session_id);

    const whole = await download(up.hash, second.token);
    expect(whole.status).toBe(200);
    expect(Buffer.from(await whole.arrayBuffer())).toEqual(data);

    const part = await download(up.hash, second.token, 'bytes=100-');
    expect(part.status).toBe(206);
    expect(part.headers.get('content-range')).toBe('bytes 100-299/300');
    expect(Buffer.from(await part.arrayBuffer())).toEqual(data.subarray(100));

    expect((await download(up.hash, second.token, 'bytes=300-')).status).toBe(416);
    expect((await download(up.hash, stranger.token)).status).toBe(404);
  });

  it('lets team members read the files of their workspace', async () => {
    const owner = await createUser();
    const workspace = await createWorkspace(owner.id);
    const data = randomBytes(40);
    const up = uploader(owner.token, data, workspace.id);
    const { session_id } = (await up.init()).data;
    await up.push(0, session_id);
    await up.finalize(session_id);

    expect((await download(up.hash, owner.token)).status).toBe(200);
    expect((await download(up.hash, (await createUser()).token)).status).toBe(404);
  });
});

describe('portal', () => {
  it('turns an upload into an entry the owner syncs, downloadable through the link', async () => {
    const user = await createUser();
    const device = await createDevice(user.id);
    const workspace_id = randomUUID();
    const share = await fetch(`${server.url}/share-links`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${device.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ profile_id: device.profileId, workspace_id, can_upload: true }),
    });
    const { token } = (await share.json()) as { token: string };

    const form = new FormData();
    form.append('file', new Blob(['from the client']), 'offer.txt');
    const uploaded = await fetch(`${server.url}/portal-api/upload`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    });
    expect(uploaded.status).toBe(201);
    const { hash } = (await uploaded.json()) as { hash: string };

    const pulled = await trpc(
      server.url,
      'sync.pull',
      { workspace_id, since_revision: 0 },
      { token: device.token, method: 'GET' },
    );
    expect(pulled.data.aspects).toMatchObject([
      { aspect_type: 'file_attachment', data: { hash, name: 'offer.txt' } },
    ]);

    const file = await fetch(`${server.url}/portal-api/file/${hash}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(await file.text()).toBe('from the client');
    // The token is no longer accepted in the address.
    const inAddress = await fetch(`${server.url}/portal-api/me?token=${token}`);
    expect(inAddress.status).toBe(401);
  });

  it('builds HTML that cannot carry markup or scripts from the client', () => {
    const html = richTextToHtml(
      JSON.stringify({
        type: 'doc',
        content: [
          { type: 'heading', attrs: { level: '1><script>' }, content: [{ type: 'text', text: '<b>' }] },
          {
            type: 'paragraph',
            content: [
              {
                type: 'text',
                text: 'link',
                marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }],
              },
              { type: 'constructor', content: [{ type: 'text', text: 'x', marks: [{ type: 'toString' }] }] },
              { type: 'image', attrs: { src: 'https://tracker.example/p.png' } },
            ],
          },
        ],
      }),
    );
    expect(html).toBe('<h1>&#60;b&#62;</h1><p>linkx</p>');
  });
});
