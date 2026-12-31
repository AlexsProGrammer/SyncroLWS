import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDevice, createUser, startServer, TEST_PASSWORD, trpc } from './helpers';

let server: Awaited<ReturnType<typeof startServer>>;
beforeAll(async () => {
  server = await startServer();
});
afterAll(async () => {
  await server.close();
});

describe('login', () => {
  it('returns a token for the right password only', async () => {
    const user = await createUser();

    const ok = await trpc(server.url, 'auth.login', { email: user.email, password: TEST_PASSWORD });
    expect(ok.status).toBe(200);
    expect(ok.data.token).toEqual(expect.any(String));

    const wrong = await trpc(server.url, 'auth.login', { email: user.email, password: 'nope' });
    expect(wrong.status).toBe(401);
  });
});

describe('sync', () => {
  it('returns pushed entities to another device, including edits and deletes', async () => {
    const user = await createUser();
    const first = await createDevice(user.id);
    const second = await createDevice(user.id, first.profileId);
    const workspace_id = randomUUID();
    const now = new Date().toISOString();
    const core = {
      id: randomUUID(),
      title: 'First title',
      description: '',
      color: '#6366f1',
      icon: 'box',
      tags: [],
      parent_id: null,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    };

    const push = (patch: Partial<typeof core> | object, base_revision: number) =>
      trpc(
        server.url,
        'sync.push',
        { workspace_id, cores: [{ ...core, ...patch, base_revision }] },
        { token: first.token },
      );
    const pull = (since_revision: number) =>
      trpc(
        server.url,
        'sync.pull',
        { workspace_id, since_revision },
        { token: second.token, method: 'GET' },
      );

    const created = await push({}, 0);
    expect(created.data.conflicts).toEqual([]);
    const afterCreate = await pull(0);
    expect(afterCreate.data.cores).toMatchObject([{ id: core.id, title: 'First title' }]);

    await push({ title: 'Second title' }, created.data.accepted[0].revision);
    const afterEdit = await pull(afterCreate.data.latest_revision);
    expect(afterEdit.data.cores).toMatchObject([{ title: 'Second title' }]);

    await push({ deleted_at: now }, afterEdit.data.latest_revision);
    const afterDelete = await pull(afterEdit.data.latest_revision);
    expect(afterDelete.data.cores).toMatchObject([{ id: core.id, deleted_at: now }]);
  });

  it('rejects requests without a token', async () => {
    const res = await trpc(server.url, 'sync.pull', { workspace_id: 'x' }, { method: 'GET' });
    expect(res.status).toBeGreaterThanOrEqual(401);
  });
});
