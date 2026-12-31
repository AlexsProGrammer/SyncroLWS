import { describe, expect, it } from 'vitest';
import { filesOf } from '@/core/fileStore';
import { mergeTags, tagsIn } from './textTags';

const doc = (...content: unknown[]) => JSON.stringify({ type: 'doc', content });
const paragraph = (text: string, marks?: unknown[]) => ({ type: 'paragraph', content: [{ type: 'text', text, marks }] });

describe('tags in the text', () => {
  it('finds them, not in code or inside words and addresses', () => {
    expect(
      tagsIn(
        doc(
          paragraph('#Büro and (#home) but not a#b, #1 or http://x.de/#top'),
          paragraph('#code', [{ type: 'code' }]),
          { type: 'codeBlock', content: [{ type: 'text', text: '#define' }] },
        ),
      ),
    ).toEqual(['Büro', 'home']);
  });

  it('keeps the tags added by hand', () => {
    expect(mergeTags(['mine', 'old', 'kept'], ['old', 'kept'], ['kept', 'new'])).toEqual(['mine', 'kept', 'new']);
  });
});

describe('pictures of a note', () => {
  it('are files of the workspace', () => {
    const content_json = doc({ type: 'image', attrs: { hash: 'abc', src: null } });
    expect(filesOf('note', { content_json }).map((f) => f.hash)).toEqual(['abc']);
  });
});
