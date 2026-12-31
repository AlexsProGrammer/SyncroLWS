// @vitest-environment node
// Real network requests: jsdom's AbortSignal does not work with Node's fetch.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTwoDevices } from '@/test/twoDevices';

describe.skipIf(!process.env['TEST_DATABASE_URL'])('sync between two devices', () => {
  let devices: Awaited<ReturnType<typeof startTwoDevices>>;
  beforeAll(async () => {
    devices = await startTwoDevices();
  }, 30_000);
  afterAll(async () => {
    await devices?.stop();
  });

  it('brings a new entity, an edit and a delete to the other device', async () => {
    const { first, second } = devices;

    const { core } = await first.store.createEntity({
      core: { title: 'First title' },
      aspects: [{ aspect_type: 'note', data: { content_md: 'text' } }],
    });
    await first.sync();
    await second.sync();
    expect(await second.store.getEntity(core.id)).toMatchObject({
      core: { title: 'First title' },
      aspects: [{ aspect_type: 'note' }],
    });

    await second.store.updateCore(core.id, { title: 'Second title' });
    await second.sync();
    await first.sync();
    expect((await first.store.getEntity(core.id))?.core.title).toBe('Second title');

    await first.store.softDeleteEntity(core.id);
    await first.sync();
    await second.sync();
    expect(await second.store.getEntity(core.id)).toBeNull();
  });

});
