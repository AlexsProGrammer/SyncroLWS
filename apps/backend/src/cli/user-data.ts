/**
 * Export or delete one user's data. Run on the server:
 *
 *   node dist/cli/user-data.js export <email> <directory>
 *   node dist/cli/user-data.js delete <email> [<workspaceId>=<newOwnerEmail> …]
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { eq } from 'drizzle-orm';
import { db, pool } from '../db/client';
import { users } from '../db/schema';
import { readFileStream } from '../storage';
import { collectUserData, deleteUser } from '../user-data';
import { record } from '../audit';

const USAGE = `Usage:
  user-data export <email> <directory>
  user-data delete <email> [<workspaceId>=<newOwnerEmail> ...]`;

async function userId(email: string): Promise<string> {
  const [user] = await db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
  if (!user) throw new Error(`No user with the email ${email}.`);
  return user.id;
}

async function main(): Promise<void> {
  const [command, email, ...rest] = process.argv.slice(2);
  const anonymous = { auth: { kind: 'anonymous' as const } };
  if (command === 'export' && email && rest[0]) {
    const id = await userId(email);
    const data = await collectUserData(id);
    const directory = path.resolve(rest[0]);
    await mkdir(path.join(directory, 'files'), { recursive: true, mode: 0o700 });
    await writeFile(path.join(directory, 'data.json'), JSON.stringify(data, null, 2), { mode: 0o600 });
    for (const { hash } of data.files) {
      await pipeline(await readFileStream(hash), createWriteStream(path.join(directory, 'files', hash)));
    }
    await record(anonymous, { action: 'user.export', target_kind: 'user', target_id: id });
    console.log(`Exported to ${directory} (${data.files.length} files).`);
  } else if (command === 'delete' && email) {
    const owners: Record<string, string> = {};
    for (const pair of rest) {
      const [workspace, owner] = pair.split('=');
      if (!workspace || !owner) throw new Error(USAGE);
      owners[workspace] = await userId(owner);
    }
    await deleteUser(await userId(email), owners);
    await record(anonymous, { action: 'user.delete', target_kind: 'user' });
    console.log('Deleted.');
  } else {
    throw new Error(USAGE);
  }
}

main()
  .catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
