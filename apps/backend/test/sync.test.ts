/** Paging, deletes, bad rows, parallel pushes and live updates. */
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { closeEventStreams } from '../src/routes/events';
import { createDevice, createUser, startServer, trpc } from './helpers';

let server: Awaited<ReturnType<typeof startServer>>;
beforeAll(async () => {
  server = await startServer();
});
afterAll(async () => {
  await closeEventStreams();
  await server.close();
});

const now = () => new Date().toISOString();

const core = (over: Record<string, unknown> = {}) => ({
  id: randomUUID(),
  title: 'Entry',
  description: '',
  color: '#6366f1',
  icon: 'box',
  tags: [],
  parent_id: null,
  created_at: now(),
  updated_at: now(),
  deleted_at: null,
  base_revision: 0,
  ...over,
});

const aspect = (entity_id: string) => ({
  id: randomUUID(),
  entity_id,
  aspect_type: 'note',
  data: {},
  tool_instance_id: null,
  sort_order: 0,
  created_at: now(),
  updated_at: now(),
  deleted_at: null,
  base_revision: 0,
});

const relation = (from: string, to: string) => ({
  id: randomUUID(),
  from_entity_id: from,
  to_entity_id: to,
  kind: 'reference',
  metadata: {},
  created_at: now(),
  base_revision: 0,
});

async function device() {
  const user = await createUser();
  const { token } = await createDevice(user.id);
  const workspace = randomUUID();
  const push = async (body: Record<string, unknown>) => {
    const res = await trpc(server.url, 'sync.push', { workspace_id: workspace, ...body }, { token });
    expect(res.status).toBe(200);
    return res.data;
  };
  const pull = async (since_revision = 0, limit = 2000) =>
    (
      await trpc(
        server.url,
        'sync.pull',
        { workspace_id: workspace, since_revision, limit },
        { token, method: 'GET' },
      )
    ).data;
  return { token, workspace, push, pull };
}

/** Follow the pages as the desktop app does and collect every id. */
async function download(pull: (since: number, limit: number) => Promise<any>, limit: number) {
  const ids = new Set<string>();
  let since = 0;
  for (let page = 0; page < 500; page += 1) {
    const result = await pull(since, limit);
    for (const kind of ['cores', 'aspects', 'relations', 'tombstones']) {
      for (const row of result[kind]) ids.add(row.id);
    }
    since = result.latest_revision;
    if (!result.has_more) return ids;
  }
  throw new Error('pull does not end');
}

describe('sync.pull', () => {
  it('skips nothing with mixed tables and small pages', async () => {
    const { push, pull } = await device();
    const expected = new Set<string>();
    let seed = 7;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const cores: string[] = [];
    for (let round = 0; round < 25; round += 1) {
      const newCores = Array.from({ length: 1 + random(4) }, () => core());
      cores.push(...newCores.map((c) => c.id));
      const pick = () => cores[random(cores.length)]!;
      const aspects = Array.from({ length: random(6) }, () => aspect(pick()));
      const relations = Array.from({ length: random(3) }, () => relation(pick(), pick()));
      await push({ cores: newCores, aspects, relations });
      for (const row of [...newCores, ...aspects, ...relations]) expected.add(row.id);
    }
    for (const limit of [1, 3, 17]) {
      expect(await download(pull, limit)).toEqual(expected);
    }
  }, 60_000);
});

describe('sync.push', () => {
  it('saves the valid rows next to invalid ones and says why', async () => {
    const { push, pull } = await device();
    const good = core();
    const badShape = core({ tags: 'not a list' });
    const badValue = core({ title: 'zero\u0000byte' });
    const result = await push({ cores: [good, badShape, badValue] });

    expect(result.accepted.map((a: { id: string }) => a.id)).toEqual([good.id]);
    expect(result.rejected.map((r: { id: string }) => r.id).sort()).toEqual(
      [badShape.id, badValue.id].sort(),
    );
    for (const row of result.rejected) expect(row.reason).toBeTruthy();
    expect((await pull()).cores).toHaveLength(1);
  });

  it('deletes aspects and relations with their entry and does not bring them back', async () => {
    const { push, pull } = await device();
    const [a, b] = [core(), core()];
    const note = aspect(a.id);
    const link = relation(a.id, b.id);
    const first = await push({ cores: [a, b], aspects: [note], relations: [link] });
    const revision = first.accepted.find((x: { id: string }) => x.id === a.id).revision;

    await push({ deletes: [{ kind: 'core', id: a.id, base_revision: revision }] });
    const after = await pull();
    expect(after.aspects).toEqual([]);
    expect(after.relations).toEqual([]);
    expect(after.tombstones.map((t: { id: string }) => t.id).sort()).toEqual(
      [a.id, note.id, link.id].sort(),
    );

    // An old device that did not hear of the deletion.
    const late = await push({ cores: [a], aspects: [aspect(a.id)] });
    expect(late.accepted).toEqual([]);
    expect(late.conflicts).toHaveLength(2);
    for (const conflict of late.conflicts) expect(conflict.deleted).toBe(true);
  });

  it('brings a deleted row back on purpose', async () => {
    const { push, pull } = await device();
    const a = core();
    await push({ cores: [a] });
    await push({ deletes: [{ kind: 'core', id: a.id, base_revision: 1e9 }] });

    const result = await push({ cores: [a], restore: true });

    expect(result.accepted).toHaveLength(1);
    const after = await pull();
    expect(after.cores).toHaveLength(1);
    expect(after.tombstones).toEqual([]);
  });

  it('loses nothing when two pushes run at the same time', async () => {
    const { push, pull } = await device();
    const batches = Array.from({ length: 4 }, () => Array.from({ length: 100 }, () => core()));
    await Promise.all(batches.map((cores) => push({ cores })));
    expect((await download(pull, 7)).size).toBe(400);
  }, 30_000);

  it('needs few queries for a large batch', async () => {
    const { push } = await device();
    const cores = Array.from({ length: 1000 }, () => core());
    const queries = vi.spyOn(Client.prototype, 'query');
    await push({ cores, aspects: cores.map((c) => aspect(c.id)) });
    // Two queries per row before; now a handful per 500 rows.
    expect(queries.mock.calls.length).toBeLessThan(40);
    queries.mockRestore();
  }, 30_000);
});

describe('GET /events', () => {
  async function listen(token: string) {
    const abort = new AbortController();
    const res = await fetch(`${server.url}/events`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: abort.signal,
    });
    expect(res.status).toBe(200);
    let text = '';
    const reader = res.body!.getReader();
    void (async () => {
      const decoder = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        text += decoder.decode(value);
      }
    })().catch(() => { /* aborted */ });
    return { text: () => text, close: () => abort.abort() };
  }

  it('tells the own devices about a push, without content', async () => {
    const mine = await device();
    const other = await device();
    const own = await listen(mine.token);
    const foreign = await listen(other.token);

    await mine.push({ cores: [core({ title: 'secret' })] });

    await vi.waitFor(() => expect(own.text()).toContain(mine.workspace));
    expect(own.text()).not.toContain('secret');
    expect(foreign.text()).not.toContain(mine.workspace);
    own.close();
    foreign.close();
  });

  it('needs a token', async () => {
    expect((await fetch(`${server.url}/events`)).status).toBe(401);
  });
});
