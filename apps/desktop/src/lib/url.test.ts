import { describe, expect, it } from 'vitest';
import { normalizeUrl } from './url';

describe('addresses of bookmarks', () => {
  it('adds https', () => {
    expect(normalizeUrl(' example.com/a?b=1 ')).toBe('https://example.com/a?b=1');
    expect(normalizeUrl('example.com:8080')).toBe('https://example.com:8080/');
    expect(normalizeUrl('HTTP://Example.com')).toBe('http://example.com/');
  });

  it('allows only http and https', () => {
    for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'mailto:a@b.c', 'data:text/html,x', 'two words', '']) {
      expect(normalizeUrl(bad)).toBeNull();
    }
  });
});
