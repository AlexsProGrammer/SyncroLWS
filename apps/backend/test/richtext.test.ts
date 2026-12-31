import { describe, expect, it } from 'vitest';
import { richTextToHtml } from '../src/portal-richtext';

describe('portal rich text', () => {
  it('shows a link to another entry as its name, without the id', () => {
    const html = richTextToHtml(
      JSON.stringify({
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'entityLink', attrs: { id: 'secret-id', label: '<Plan>' } }] }],
      }),
    );
    expect(html).toContain('&lt;Plan&gt;');
    expect(html).not.toContain('secret-id');
  });
});
