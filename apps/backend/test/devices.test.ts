/** Profiles, pairing, the workspace list, tool instances and ownership. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeEventStreams } from '../src/routes/events';
import { createDevice, createUser, createWorkspace, startServer, trpc } from './helpers';

let server: Awaited<ReturnType<typeof startServer>>;
beforeAll(async () => {
  server = await startServer();
});
afterAll(async () => {
  await closeEventStreams();
  await server.close();
});

const call = (procedure: string, input: unknown, token: string, method: 'GET' | 'POST' = 'POST') =>
  trpc(server.url, procedure, input, { token, method });
const now = () => new Date().toISOString();

const pair = (token: string, profileId: string) =>
  call('auth.devices.pair', { deviceName: 'Laptop', profileId }, token);

const workspace = (id: string, name: string, base_revision = 0) => ({
  id,
  name,
  created_at: now(),
  updated_at: now(),
  base_revision,
});

describe('profiles and pairing', () => {
  it('lets a normal user pair a device for their own profile and list it', async () => {
    const alice = await createUser();
    const profileId = randomUUID();
    expect((await pair(alice.token, profileId)).status).toBe(200);

    const list = await call('auth.profiles.list', undefined, alice.token, 'GET');
    expect(list.data.map((p: { id: string }) => p.id)).toEqual([profileId]);
  });

  it('does not let Bob pair with the profile of Alice', async () => {
    const alice = await createUser();
    const bob = await createUser();
    const profileId = randomUUID();
    await pair(alice.token, profileId);

    expect((await pair(bob.token, profileId)).status).toBe(403);
    expect((await call('auth.profiles.create', { id: profileId, name: 'x' }, bob.token)).status).toBe(403);
    expect((await call('auth.profiles.list', undefined, bob.token, 'GET')).data).toEqual([]);
  });

  it('lets a device disconnect only devices of its own profile', async () => {
    const user = await createUser();
    const one = await createDevice(user.id);
    const sibling = await createDevice(user.id, one.profileId);
    const other = await createDevice(user.id);

    await call('auth.devices.revoke', { id: other.id }, one.token);
    await call('auth.devices.revoke', { id: sibling.id }, one.token);

    expect((await call('auth.me', undefined, other.token, 'GET')).status).toBe(200);
    expect((await call('auth.me', undefined, sibling.token, 'GET')).status).toBe(401);
  });
});

describe('workspace list', () => {
  it('reaches the second device of a profile and nobody else', async () => {
    const user = await createUser();
    const first = await createDevice(user.id);
    const second = await createDevice(user.id, first.profileId);
    const stranger = await createDevice((await createUser()).id);
    const id = randomUUID();

    await call('sync.workspaceList', { workspaces: [workspace(id, 'Work')] }, first.token);
    const seen = await call('sync.workspaceList', {}, second.token);
    expect(seen.data.workspaces).toMatchObject([{ id, name: 'Work' }]);
    expect((await call('sync.workspaceList', {}, stranger.token)).data.workspaces).toEqual([]);
  });

  it('does not let an old version replace a newer one', async () => {
    const device = await createDevice((await createUser()).id);
    const id = randomUUID();
    await call('sync.workspaceList', { workspaces: [workspace(id, 'First')] }, device.token);

    const res = await call('sync.workspaceList', { workspaces: [workspace(id, 'Stale')] }, device.token);
    expect(res.data.workspaces[0].name).toBe('First');
  });
});

describe('tool instances', () => {
  it('are pushed, pulled and refused to other profiles', async () => {
    const user = await createUser();
    const device = await createDevice(user.id);
    const workspaceId = randomUUID();
    const tool = {
      id: randomUUID(),
      tool_id: 'tasks',
      name: 'Board',
      config: { shortcut: '2' },
      created_at: now(),
      updated_at: now(),
      base_revision: 0,
    };
    const push = await call('sync.push', { workspace_id: workspaceId, tools: [tool] }, device.token);
    expect(push.data.accepted).toMatchObject([{ kind: 'tool', id: tool.id }]);

    const pull = await call('sync.pull', { workspace_id: workspaceId }, device.token, 'GET');
    expect(pull.data.tools).toMatchObject([{ id: tool.id, name: 'Board', config: { shortcut: '2' } }]);

    const stranger = await createDevice((await createUser()).id);
    const foreign = await call(
      'sync.push',
      { workspace_id: workspaceId, tools: [{ ...tool, name: 'Mine now' }] },
      stranger.token,
    );
    expect(foreign.data.rejected).toMatchObject([{ kind: 'tool', id: tool.id }]);
  });
});

describe('team workspaces', () => {
  it('always have exactly one owner after a transfer', async () => {
    const owner = await createUser();
    const member = await createUser();
    const { id } = await createWorkspace(owner.id);
    await call('auth.workspaces.invite', { workspace_id: id, email: member.email }, owner.token);

    const res = await call(
      'auth.workspaces.transferOwnership',
      { workspace_id: id, user_id: member.id },
      owner.token,
    );
    expect(res.status).toBe(200);
    const members = await call('auth.workspaces.members', { workspace_id: id }, owner.token, 'GET');
    expect(
      Object.fromEntries(members.data.map((m: any) => [m.user_id, m.role])),
    ).toEqual({ [owner.id]: 'editor', [member.id]: 'owner' });
  });

  it('can be shared again after a failed upload, but not by someone else', async () => {
    const owner = await createUser();
    const other = await createUser();
    const id = randomUUID();
    const share = (token: string) => call('auth.workspaces.create', { id, name: 'Team' }, token);

    expect((await share(owner.token)).status).toBe(200);
    expect((await share(owner.token)).status).toBe(200);
    expect((await share(other.token)).status).toBe(409);
  });

  it('take no more changes once deleted', async () => {
    const owner = await createUser();
    const { id } = await createWorkspace(owner.id);
    await call('auth.workspaces.softDelete', { id }, owner.token);

    const push = await call('sync.push', { workspace_id: id }, owner.token);
    expect(push.status).toBe(403);
  });
});
