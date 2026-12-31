import { describe, expect, it } from 'vitest';
import { env, exampleSecrets } from '../src/config/env';

describe('production settings', () => {
  it('names secrets that are published example values', () => {
    expect(
      exampleSecrets({
        ...env,
        JWT_SECRET: 'change-me-to-a-random-string-at-least-32-chars!!',
        DATABASE_URL: 'postgresql://syncrohws:syncrohws@postgres:5432/syncrohws',
        MINIO_SECRET_KEY: 'syncrohws_secret',
      }),
    ).toEqual(['JWT_SECRET', 'DATABASE_URL (password)', 'MINIO_SECRET_KEY']);
  });
});
