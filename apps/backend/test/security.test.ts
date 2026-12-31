// Plan 03: users can only reach their own data.
import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const stored = vi.hoisted(() => new Map<string, Buffer>());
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
  readFileStream: async (hash: string) => Readable.from([stored.get(hash)!]),
  removeFile: async (hash: string) => void stored.delete(hash),
}));

import { db } from '../src/db/client';
import { auditLog, baseEntities, devices, files, shareLinks, users } from '../src/db/schema';
import { hashToken, signDeviceToken } from '../src/auth';
import { touchDevice } from '../src/device-seen';
import { collectOrphanedFiles } from '../src/files';
import { cleanUpAuditLog, shortenIp } from '../src/maintenance';
import { resetLoginLimits } from '../src/rate-limit';
import { collectUserData, deleteUser } from '../src/user-data';
import { createDevice, createUser, createWorkspace, startServer, TEST_PASSWORD, trpc } from './helpers';

let server: Awaited<ReturnType<typeof startServer>>;
beforeAll(async () => {
  server = await startServer();
});
afterAll(async () => {
  await server.close();
});
beforeEach(resetLoginLimits);

const now = () => new Date().toISOString();

function core(patch: object = {}) {
  return {
    id: randomUUID(),
    title: 'Alice',
    description: '',
    color: '#6366f1',
    icon: 'box',
    tags: [],
    parent_id: null,
    created_at: now(),
    updated_at: now(),
    deleted_at: null,
    base_revision: 0,
    ...patch,
  };
}
function aspect(entity_id: string, aspect_type: string, data: object) {
  return {
    id: randomUUID(),
    entity_id,
    aspect_type,
    data,
    tool_instance_id: null,
    sort_order: 0,
    created_at: now(),
    updated_at: now(),
    deleted_at: null,
    base_revision: 0,
  };
}
function relation(from_entity_id: string, to_entity_id: string) {
  return {
    id: randomUUID(),
    from_entity_id,
    to_entity_id,
    kind: 'reference',
    metadata: {},
    created_at: now(),
    base_revision: 0,
  };
}

const push = (token: string, workspace_id: string, batch: object) =>
  trpc(server.url, 'sync.push', { workspace_id, ...batch }, { token });
const pull = (token: string, workspace_id: string) =>
  trpc(server.url, 'sync.pull', { workspace_id, since_revision: 0 }, { token, method: 'GET' });

async function rest(path: string, token: string | null, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (typeof init.body === 'string') headers.set('Content-Type', 'application/json');
  const res = await fetch(`${server.url}${path}`, { ...init, headers });
  const text = await res.text();
  let body: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: res.status, body, headers: res.headers };
}

async function upload(token: string, content: string, workspaceId?: string, path = '/upload') {
  const form = new FormData();
  if (workspaceId) form.set('workspace_id', workspaceId);
  form.set('file', new Blob([content]), 'file.txt');
  return rest(path, token, { method: 'POST', body: form });
}

async function share(token: string, profile_id: string, workspace_id: string, extra: object = {}) {
  return rest('/share-links', token, {
    method: 'POST',
    body: JSON.stringify({ profile_id, workspace_id, ...extra }),
  });
}

/** A personal device with one entry, one aspect and one relation. */
async function alice() {
  const user = await createUser();
  const device = await createDevice(user.id);
  const workspace = randomUUID();
  const one = core();
  const two = core();
  const note = aspect(one.id, 'note', { content_md: 'private' });
  const link = relation(one.id, two.id);
  const res = await push(device.token, workspace, {
    cores: [one, two],
    aspects: [note],
    relations: [link],
  });
  expect(res.data.accepted).toHaveLength(4);
  return { user, device, workspace, one, two, note, link };
}

describe('phase 1: sync only touches own rows', () => {
  it('refuses changes, deletes and restores by another device or user', async () => {
    const a = await alice();
    const before = (await pull(a.device.token, a.workspace)).data;

    const bobUser = await createUser();
    const bobDevice = await createDevice(bobUser.id);
    const bobWorkspace = await createWorkspace(bobUser.id);
    const attempts = [
      [bobDevice.token, a.workspace],
      [bobDevice.token, randomUUID()],
      [bobUser.token, bobWorkspace.id],
    ] as const;

    for (const [token, workspace] of attempts) {
      const res = await push(token, workspace, {
        cores: [{ ...a.one, title: 'Bob', base_revision: 1e9 }],
        aspects: [{ ...a.note, data: { content_md: 'Bob' }, base_revision: 1e9 }],
        relations: [{ ...a.link, metadata: { by: 'Bob' }, base_revision: 1e9 }],
        deletes: [
          { kind: 'core', id: a.one.id, base_revision: 1e9 },
          { kind: 'aspect', id: a.note.id, base_revision: 1e9 },
          { kind: 'relation', id: a.link.id, base_revision: 1e9 },
        ],
      });
      expect(res.data.accepted).toEqual([]);
      expect(res.data.conflicts).toEqual([]);
      expect(res.data.rejected).toHaveLength(6);
    }
    expect((await pull(a.device.token, a.workspace)).data).toEqual(before);

    // Restore after a hard delete.
    await push(a.device.token, a.workspace, {
      deletes: [{ kind: 'core', id: a.two.id, base_revision: 1e9 }],
    });
    const restore = await push(bobDevice.token, a.workspace, {
      cores: [{ ...a.two, base_revision: 1e9 }],
      deletes: [{ kind: 'core', id: a.two.id, base_revision: 1e9 }],
    });
    expect(restore.data.rejected).toHaveLength(2);
  });

  it('refuses entries and links that point at someone else’s entries', async () => {
    const a = await alice();
    const bob = await createDevice((await createUser()).id);
    const own = core();
    const res = await push(bob.token, randomUUID(), {
      cores: [own],
      aspects: [aspect(a.one.id, 'note', {})],
      relations: [relation(own.id, a.one.id), relation(a.one.id, own.id)],
    });
    expect(res.data.accepted).toMatchObject([{ id: own.id }]);
    expect(res.data.rejected).toHaveLength(3);
  });

  it('keeps devices of non-members out of team workspaces', async () => {
    const owner = await createUser();
    const workspace = await createWorkspace(owner.id);
    const bob = await createDevice((await createUser()).id);
    expect((await push(bob.token, workspace.id, { cores: [core()] })).status).toBe(403);
    const own = await createDevice(owner.id);
    expect((await push(own.token, workspace.id, { cores: [core()] })).data.accepted).toHaveLength(1);
  });

  it('does not let a user take over a personal workspace id', async () => {
    const a = await alice();
    const bob = await createUser();
    const create = (token: string) =>
      trpc(server.url, 'auth.workspaces.create', { id: a.workspace, name: 'x' }, { token });
    expect((await create(bob.token)).status).toBe(409);
    expect((await create(a.user.token)).status).toBe(200);
  });
});

describe('phase 2: share links', () => {
  it('lets only the owner create, list and revoke', async () => {
    const owner = await createUser();
    const workspace = await createWorkspace(owner.id);
    const created = await share(owner.token, 'enterprise', workspace.id);
    expect(created.status).toBe(201);
    const id = created.body.share.id;

    for (const bob of [await createUser(), await createUser('admin')]) {
      expect((await share(bob.token, 'enterprise', workspace.id)).status).toBe(403);
      expect((await rest(`/share-links/${id}`, bob.token, { method: 'DELETE' })).status).toBe(403);
      expect((await rest('/share-links', bob.token)).body.links).toEqual([]);
      const viaTrpc = await trpc(server.url, 'auth.shareLinks.revoke', { id }, { token: bob.token });
      expect(viaTrpc.status).toBe(403);
      const list = await trpc(server.url, 'auth.shareLinks.list', undefined, {
        token: bob.token,
        method: 'GET',
      });
      expect(list.data ?? []).toEqual([]);
    }
    expect((await rest(`/share-links/${id}`, owner.token, { method: 'DELETE' })).status).toBe(200);
  });

  it('limits devices to their profile and checks the parent entry', async () => {
    const a = await alice();
    const bob = await createDevice((await createUser()).id);
    expect((await share(bob.token, a.device.profileId, a.workspace)).status).toBe(403);
    const foreignParent = await share(bob.token, bob.profileId, a.workspace, {
      parent_entity_id: a.one.id,
    });
    expect(foreignParent.status).toBe(400);
    const ok = await share(a.device.token, a.device.profileId, a.workspace, {
      parent_entity_id: a.one.id,
    });
    expect(ok.status).toBe(201);
    const [row] = await db.select().from(shareLinks).where(eq(shareLinks.id, ok.body.share.id));
    expect(row).toMatchObject({ created_by_user_id: a.user.id, created_by_device_id: a.device.id });
  });
});

describe('phase 3: login and tokens', () => {
  const login = (email: string, password: string) =>
    trpc(server.url, 'auth.login', { email, password });
  const me = (token: string) => trpc(server.url, 'auth.me', undefined, { token, method: 'GET' });

  it('answers the 11th attempt with 429', async () => {
    const user = await createUser();
    for (let i = 0; i < 10; i += 1) expect((await login(user.email, 'wrong')).status).toBe(401);
    expect((await login(user.email, TEST_PASSWORD)).status).toBe(429);
  });

  it('ends other sessions on a password change and refuses short passwords', async () => {
    const user = await createUser();
    const paired = await createDevice(user.id);
    const change = (newPassword: string, token: string) =>
      trpc(server.url, 'auth.changePassword', { currentPassword: TEST_PASSWORD, newPassword }, { token });

    expect((await change('123456789', user.token)).status).toBe(400);
    const changed = await change('a-much-longer-one', user.token);
    expect((await me(user.token)).status).toBe(401);
    expect((await me(changed.data.token)).status).toBe(200);
    expect((await me(paired.token)).status).toBe(401);
  });

  it('rejects the device of a disabled user on the next request', async () => {
    const user = await createUser();
    const device = await createDevice(user.id);
    expect((await me(device.token)).status).toBe(200);
    await db.update(users).set({ disabled_at: new Date() }).where(eq(users.id, user.id));
    expect((await me(device.token)).status).toBe(401);
  });

  it('renews a device token without locking the device out', async () => {
    const device = await createDevice((await createUser()).id);
    const renewed = (await trpc(server.url, 'auth.devices.renew', {}, { token: device.token })).data
      .token;
    // The response could have been lost, so the old one still works.
    expect((await me(device.token)).status).toBe(200);
    expect((await me(renewed)).status).toBe(200);
    await vi.waitFor(async () => {
      const [row] = await db.select().from(devices).where(eq(devices.id, device.id));
      expect(row!.previous_token_hash).toBeNull();
    });
    expect((await me(device.token)).status).toBe(401);
  });

  it('keeps the old token when the bookkeeping of the renew request runs late', async () => {
    const device = await createDevice((await createUser()).id);
    const renewed = signDeviceToken(device.id, randomUUID(), device.profileId);
    expect(renewed).not.toBe(device.token);
    await db
      .update(devices)
      .set({ token_hash: hashToken(renewed), previous_token_hash: hashToken(device.token) })
      .where(eq(devices.id, device.id));

    // What the request that asked for the new token does, after `renew` is done.
    await touchDevice(device.id, hashToken(device.token));

    const [row] = await db.select().from(devices).where(eq(devices.id, device.id));
    expect(row!.previous_token_hash).toBe(hashToken(device.token));
  });
});

describe('phase 4: files and portal', () => {
  const hashOf = (content: string) => createHash('sha256').update(content).digest('hex');

  it('does not tell others about a file and only removes the own reference', async () => {
    const a = await createDevice((await createUser()).id);
    const bob = await createDevice((await createUser()).id);
    const content = randomUUID();
    const hash = hashOf(content);
    const remove = (token: string) => rest(`/upload/${hash}`, token, { method: 'DELETE' });

    expect((await upload(a.token, content)).body.deduplicated).toBe(false);
    expect((await remove(bob.token)).status).toBe(404);
    expect((await upload(bob.token, content)).body.deduplicated).toBe(false);

    expect((await remove(bob.token)).status).toBe(200);
    await collectOrphanedFiles(0);
    expect(stored.has(hash)).toBe(true);
    expect((await remove(a.token)).status).toBe(200);
    await collectOrphanedFiles(0);
    expect(stored.has(hash)).toBe(false);
    expect(await db.select().from(files).where(eq(files.hash, hash))).toEqual([]);
  });

  it('keeps files that never had a reference', async () => {
    const hash = hashOf(randomUUID());
    await db.insert(files).values({ hash, minio_path: 'x', size_bytes: 1 });
    await collectOrphanedFiles(0);
    expect(await db.select().from(files).where(eq(files.hash, hash))).toHaveLength(1);
  });

  it('keeps chunked uploads of two callers apart', async () => {
    const a = await createDevice((await createUser()).id);
    const bob = await createDevice((await createUser()).id);
    const content = randomUUID();
    const hash = hashOf(content);
    const call = (token: string, name: string, input: object) =>
      trpc(server.url, `upload.${name}`, { hash, ...input }, { token });
    await call(a.token, 'initChunked', { total_size: content.length, mime_type: 't', chunk_count: 1 });
    await call(a.token, 'pushChunk', { chunk_index: 0, data: Buffer.from(content).toString('base64') });
    expect((await call(bob.token, 'finalizeChunked', {})).status).toBe(400);
    expect((await call(a.token, 'finalizeChunked', {})).status).toBe(200);
  });

  it('shows only the listed fields', async () => {
    const user = await createUser();
    const device = await createDevice(user.id);
    const workspace = randomUUID();
    const task = core({ title: 'Task' });
    const tracked = core({ title: 'Secret client call' });
    const attached = core({ title: 'File' });
    const content = randomUUID();
    await upload(device.token, content);
    await push(device.token, workspace, {
      cores: [task, tracked, attached],
      aspects: [
        aspect(task.id, 'task', {
          status: 'todo',
          assigned_to: 'Carol',
          comments: [{ id: '1', text: 'internal' }],
          checklist: [{ id: '1', text: 'a', checked: true, note: 'internal' }],
        }),
        aspect(tracked.id, 'time_log', { start: now(), hourly_rate_cents: 9000, window_title: 'x' }),
        aspect(attached.id, 'file_attachment', { hash: hashOf(content), name: 'a.txt' }),
      ],
    });
    const { body: created } = await share(device.token, device.profileId, workspace);
    const portal = (path: string) => rest(`/portal-api${path}`, created.token);

    const { body: data } = await portal('/data');
    expect(data.cores.map((c: { title: string }) => c.title).sort()).toEqual(['File', 'Task']);
    expect(Object.keys(data.cores[0]).sort()).toMatchInlineSnapshot(`
      [
        "color",
        "created_at",
        "description",
        "icon",
        "id",
        "parent_id",
        "tags",
        "title",
        "updated_at",
      ]
    `);
    expect(Object.keys(data.aspects[0]).sort()).toMatchInlineSnapshot(`
      [
        "aspect_type",
        "data",
        "entity_id",
        "id",
      ]
    `);
    expect(data.aspects.find((a: { aspect_type: string }) => a.aspect_type === 'task').data).toEqual({
      status: 'todo',
      checklist: [{ id: '1', text: 'a', checked: true }],
    });
    expect(Object.keys((await portal('/me')).body).sort()).toMatchInlineSnapshot(`
      [
        "can_submit",
        "can_upload",
        "expires_at",
        "id",
        "label",
      ]
    `);

    const download = await portal(`/file/${hashOf(content)}`);
    expect(download.status).toBe(200);
    expect(download.body).toBe(content);
  });

  it('does not hand out a file just because an entry names its hash', async () => {
    const a = await createDevice((await createUser()).id);
    const content = randomUUID();
    await upload(a.token, content);

    const bob = await createDevice((await createUser()).id);
    const workspace = randomUUID();
    const entry = core();
    await push(bob.token, workspace, {
      cores: [entry],
      aspects: [aspect(entry.id, 'file_attachment', { hash: hashOf(content) })],
    });
    const { body } = await share(bob.token, bob.profileId, workspace);
    expect((await rest(`/portal-api/file/${hashOf(content)}`, body.token)).status).toBe(404);
  });

  it('shows a team link the team’s entries and limits submissions', async () => {
    const owner = await createUser();
    const workspace = await createWorkspace(owner.id);
    const { body } = await share(owner.token, 'local-profile', workspace.id, { can_submit: true });
    const submit = () =>
      rest('/portal-api/submit', body.token, {
        method: 'POST',
        body: JSON.stringify({ title: 'From a client', body: 'Hello' }),
      });
    expect((await submit()).status).toBe(201);
    expect((await rest('/portal-api/data', body.token)).body.cores).toHaveLength(1);
    await db.update(shareLinks).set({ submission_count: 100 }).where(eq(shareLinks.id, body.share.id));
    expect((await submit()).status).toBe(429);
  });
});

describe('phase 5: operation', () => {
  it('reports health and readiness', async () => {
    expect((await rest('/health', null)).status).toBe(200);
    expect((await rest('/ready', null)).body).toEqual({ database: true, storage: true });
  });

  it('allows the desktop app’s origin only', async () => {
    const allow = async (origin: string) =>
      (await rest('/health', null, { headers: { Origin: origin } })).headers.get(
        'access-control-allow-origin',
      );
    expect(await allow('tauri://localhost')).toBe('tauri://localhost');
    expect(await allow('https://evil.example')).toBeNull();
  });

  it('does not reveal internals of a bad request', async () => {
    const res = await rest('/share-links', (await createUser()).token, { method: 'POST', body: '{' });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Invalid request.' });
  });
});

describe('phase 6: privacy', () => {
  it('shortens IP addresses after 7 days and deletes old entries', async () => {
    expect(shortenIp('::ffff:203.0.113.9')).toBe('203.0.113.0/24');
    expect(shortenIp('2001:db8::1')).toBe('2001:db8:0::/48');
    const day = 24 * 60 * 60 * 1000;
    const action = `test.${randomUUID()}`;
    for (const age of [0, 8, 200]) {
      await db
        .insert(auditLog)
        .values({ action, ip_addr: '203.0.113.9', ts: new Date(Date.now() - age * day) });
    }
    await cleanUpAuditLog(180);
    const rows = await db.select().from(auditLog).where(eq(auditLog.action, action));
    expect(rows.map((r) => r.ip_addr).sort()).toEqual(['203.0.113.0/24', '203.0.113.9']);
  });

  it('pages through the audit log', async () => {
    const admin = await createUser('admin');
    const action = `test.${randomUUID()}`;
    await db.insert(auditLog).values([{ action }, { action }, { action }]);
    const list = (before_id?: string) =>
      trpc(server.url, 'auth.audit.list', { action, limit: 2, before_id }, {
        token: admin.token,
        method: 'GET',
      });
    const first = (await list()).data;
    const second = (await list(first[1].id)).data;
    expect(new Set([...first, ...second].map((r) => r.id)).size).toBe(3);
  });

  it('exports and then deletes everything about a user', async () => {
    const a = await alice();
    const colleague = await createUser();
    const team = await createWorkspace(a.user.id);
    await trpc(
      server.url,
      'auth.workspaces.invite',
      { workspace_id: team.id, email: colleague.email },
      { token: a.user.token },
    );
    await upload(a.device.token, a.user.id);
    await share(a.device.token, a.device.profileId, a.workspace);
    await trpc(server.url, 'auth.login', { email: a.user.email, password: TEST_PASSWORD });

    const data = await collectUserData(a.user.id);
    expect(data.files).toHaveLength(1);
    expect(JSON.stringify(data)).toContain('private');
    expect(JSON.stringify(data)).not.toContain('password_hash');

    await expect(deleteUser(a.user.id)).rejects.toThrow(/new owner/);
    await deleteUser(a.user.id, { [team.id]: colleague.id });

    const { rows: tables } = await db.execute(
      sql`SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema()`,
    );
    for (const { table_name } of tables as { table_name: string }[]) {
      for (const needle of [a.user.id, a.user.email, a.device.id, a.device.profileId]) {
        const found = await db.execute(
          sql`SELECT 1 FROM ${sql.identifier(table_name)} t WHERE t::text ILIKE ${`%${needle}%`}`,
        );
        expect(found.rows, `${table_name} still names ${needle}`).toHaveLength(0);
      }
    }
    expect(await db.select().from(baseEntities).where(eq(baseEntities.id, a.one.id))).toEqual([]);
  });
});
