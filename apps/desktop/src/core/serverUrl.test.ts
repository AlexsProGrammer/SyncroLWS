import { describe, expect, it } from 'vitest';
import { getServerUrlError } from './serverUrl';

describe('getServerUrlError', () => {
  it.each(['https://sync.example.com', 'http://localhost:3033', 'http://127.0.0.1:3033/'])(
    'accepts %s',
    (url) => expect(getServerUrlError(url)).toBeNull(),
  );

  it.each([
    'http://192.168.1.20:3033',
    'http://localhost.example.com',
    'ftp://sync.example.com',
    'sync.example.com',
    '',
  ])('rejects %j', (url) => expect(getServerUrlError(url)).toEqual(expect.any(String)));
});
