/**
 * A backend with its own database and one user with a paired profile, for the
 * two-device tests in `apps/desktop`. Prints one JSON line when ready and
 * cleans up when its stdin closes.
 */
import { createTestDatabase, testEnv } from './database';

async function main(): Promise<void> {
  const database = await createTestDatabase();
  Object.assign(process.env, testEnv(database.url));

  const { startServer, createUser, createDevice } = await import('./helpers');
  const server = await startServer();
  const user = await createUser();
  const first = await createDevice(user.id);
  const second = await createDevice(user.id, first.profileId);

  console.log(
    JSON.stringify({ ready: true, url: server.url, profileId: first.profileId, devices: [first, second] }),
  );

  process.stdin.resume();
  process.stdin.on('end', () => {
    void server
      .close()
      .then(database.drop)
      .finally(() => process.exit(0));
  });
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
