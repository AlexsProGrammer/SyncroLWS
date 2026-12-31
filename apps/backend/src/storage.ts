/** The one MinIO client of the backend. */
import { Client as MinioClient } from 'minio';
import type { Readable } from 'node:stream';
import { env } from './config/env';

const url = new URL(env.MINIO_URL);
const minio = new MinioClient({
  endPoint: url.hostname,
  port: parseInt(url.port) || (url.protocol === 'https:' ? 443 : 9000),
  useSSL: url.protocol === 'https:',
  accessKey: env.MINIO_ACCESS_KEY,
  secretKey: env.MINIO_SECRET_KEY,
});
const BUCKET = env.MINIO_BUCKET;

export const objectKey = (hash: string): string => `files/${hash}`;
export const minioPath = (hash: string): string => `${BUCKET}/${objectKey(hash)}`;

export async function ensureBucket(): Promise<void> {
  if (!(await minio.bucketExists(BUCKET))) await minio.makeBucket(BUCKET);
}

export async function putFile(
  hash: string,
  data: Buffer | Readable,
  size: number,
  mimeType: string,
): Promise<void> {
  await minio.putObject(BUCKET, objectKey(hash), data, size, { 'Content-Type': mimeType });
}

export async function readFileStream(
  hash: string,
  range?: { start: number; end: number },
): Promise<Readable> {
  return range
    ? minio.getPartialObject(BUCKET, objectKey(hash), range.start, range.end - range.start + 1)
    : minio.getObject(BUCKET, objectKey(hash));
}

export async function removeFile(hash: string): Promise<void> {
  await minio.removeObject(BUCKET, objectKey(hash));
}
