/** Users, workspaces, tokens and a running server for backend tests. */
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import { app } from '../src/app';
import { hashPassword, hashToken, signDeviceToken, signUserToken, type OrgRole } from '../src/auth';
import { db } from '../src/db/client';
import { devices, users, workspaceMembers, workspaces } from '../src/db/schema';

export const TEST_PASSWORD = 'correct-horse-battery';

export async function startServer(): Promise<{ url: string; close: () => Promise<void> }> {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise((resolve, reject) => {
        server.closeAllConnections();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

export async function createUser(orgRole: OrgRole = 'member') {
  const email = `${randomUUID()}@example.test`;
  const [user] = await db
    .insert(users)
    .values({ email, password_hash: await hashPassword(TEST_PASSWORD), org_role: orgRole })
    .returning();
  return { id: user!.id, email, token: signUserToken(user!.id, orgRole) };
}

export async function createWorkspace(ownerId: string) {
  const id = randomUUID();
  await db.insert(workspaces).values({ id, owner_user_id: ownerId, name: 'Test workspace' });
  await db.insert(workspaceMembers).values({ workspace_id: id, user_id: ownerId, role: 'owner' });
  return { id };
}

/** A paired device, as `auth.devices.pair` would create it. */
export async function createDevice(userId: string, profileId: string = randomUUID()) {
  const [device] = await db
    .insert(devices)
    .values({ user_id: userId, name: 'Test device', profile_id: profileId, token_hash: 'pending' })
    .returning();
  const token = signDeviceToken(device!.id, userId, profileId);
  await db.update(devices).set({ token_hash: hashToken(token) }).where(eq(devices.id, device!.id));
  return { id: device!.id, profileId, token };
}

export async function trpc(
  url: string,
  procedure: string,
  input: unknown,
  options: { token?: string; method?: 'GET' | 'POST' } = {},
) {
  const method = options.method ?? 'POST';
  const query = method === 'GET' ? `?input=${encodeURIComponent(JSON.stringify(input))}` : '';
  const res = await fetch(`${url}/trpc/${procedure}${query}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
    },
    body: method === 'POST' ? JSON.stringify(input) : undefined,
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const body = (await res.json()) as any;
  return { status: res.status, data: body?.result?.data };
}
