// @vitest-environment node
// Real network requests: jsdom's AbortSignal does not work with Node's fetch.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTwoDevices } from '@/test/twoDevices';

describe.skipIf(!process.env['TEST_DATABASE_URL'])('repairing the server', () => {
  let devices: Awaited<ReturnType<typeof startTwoDevices>>;
  beforeAll(async () => {
    devices = await startTwoDevices();
  }, 30_000);
  afterAll(async () => {
    await devices?.stop();
  });

  it('refills a server that lost its entries', async () => {
    const { first, second } = devices;
    const { core } = await first.store.createEntity({
      core: { title: 'Lost on the server' },
      aspects: [{ aspect_type: 'task' }],
    });
    await first.sync();
    await devices.loseServerEntities();

    await first.uploadEverythingAgain();

    // Rows come back with new revisions, so the other device receives them.
    await second.sync();
    expect((await second.store.getEntity(core.id))?.core.title).toBe('Lost on the server');
  });
});
