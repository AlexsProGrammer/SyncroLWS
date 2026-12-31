/**
 * Upload limits and staging files, shared by the upload routes.
 */
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import fse from 'fs-extra';
import multer from 'multer';
import { lt } from 'drizzle-orm';
import { db } from './db/client';
import { uploadSessions } from './db/schema';
import { env } from './config/env';

export const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

export const stagingPath = (name: string): string => path.join(env.UPLOAD_DIR, name);

/** One-request uploads go to disk, not into memory. The caller removes the file. */
export const diskUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, done) => {
      fse.ensureDir(env.UPLOAD_DIR).then(
        () => done(null, env.UPLOAD_DIR),
        (err: Error) => done(err, env.UPLOAD_DIR),
      );
    },
    filename: (_req, _file, done) => done(null, `single-${randomUUID()}`),
  }),
  limits: { fileSize: Math.min(100 * 1024 * 1024, env.MAX_FILE_BYTES) },
});

/** Delete uploads that were never finished, and their staging files. */
export async function cleanUpUploads(now = Date.now()): Promise<void> {
  const before = new Date(now - SESSION_TTL_MS);
  const old = await db
    .delete(uploadSessions)
    .where(lt(uploadSessions.created_at, before))
    .returning({ id: uploadSessions.id });
  for (const { id } of old) await fse.remove(stagingPath(id));
  // Files left behind by a crash have no session.
  if (!(await fse.pathExists(env.UPLOAD_DIR))) return;
  for (const name of await fse.readdir(env.UPLOAD_DIR)) {
    const file = stagingPath(name);
    const stat = await fse.stat(file).catch(() => null);
    if (stat && stat.mtimeMs < before.getTime()) await fse.remove(file);
  }
}
