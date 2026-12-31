/**
 * TipTap JSON → HTML for the portal. Safe by construction: only the tags
 * written here can appear, and every text and attribute is escaped.
 */
interface Node {
  type?: unknown;
  text?: unknown;
  attrs?: Record<string, unknown>;
  marks?: { type?: unknown; attrs?: Record<string, unknown> }[];
  content?: unknown;
}

const BLOCKS: Record<string, string> = {
  paragraph: 'p',
  bulletList: 'ul',
  orderedList: 'ol',
  listItem: 'li',
  taskList: 'ul',
  taskItem: 'li',
  blockquote: 'blockquote',
  table: 'table',
  tableRow: 'tr',
  tableCell: 'td',
  tableHeader: 'th',
};

const MARKS: Record<string, string> = {
  bold: 'strong',
  italic: 'em',
  strike: 's',
  underline: 'u',
  code: 'code',
  highlight: 'mark',
};

const MAX_DEPTH = 30;

const escape = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const safeLink = (href: unknown): string | null =>
  typeof href === 'string' && /^(https?:|mailto:)/i.test(href.trim()) ? href.trim() : null;

function text(node: Node): string {
  let out = escape(String(node.text ?? ''));
  for (const mark of node.marks ?? []) {
    const type = String(mark.type);
    const tag = Object.hasOwn(MARKS, type) ? MARKS[type] : undefined;
    const href = type === 'link' ? safeLink(mark.attrs?.['href']) : null;
    if (tag) out = `<${tag}>${out}</${tag}>`;
    else if (href) {
      out = `<a href="${escape(href)}" rel="noopener noreferrer nofollow" target="_blank">${out}</a>`;
    }
  }
  return out;
}

function render(node: Node, depth: number): string {
  if (!node || typeof node !== 'object' || depth > MAX_DEPTH) return '';
  const type = String(node.type);
  if (type === 'text') return text(node);
  if (type === 'hardBreak') return '<br>';
  // A link to another entry: the client only sees what it was called.
  if (type === 'entityLink') return escape(String(node.attrs?.['label'] ?? ''));
  if (type === 'horizontalRule') return '<hr>';
  const children = Array.isArray(node.content)
    ? node.content.map((child) => render(child as Node, depth + 1)).join('')
    : '';
  if (type === 'heading') {
    const level = Math.min(6, Math.max(1, Number(node.attrs?.['level']) || 1));
    return `<h${level}>${children}</h${level}>`;
  }
  if (type === 'codeBlock') return `<pre><code>${children}</code></pre>`;
  if (type === 'taskItem') return `<li>${node.attrs?.['checked'] ? '☑' : '☐'} ${children}</li>`;
  const tag = Object.hasOwn(BLOCKS, type) ? BLOCKS[type] : undefined;
  // Anything unknown (images, embeds) only shows its text.
  return tag ? `<${tag}>${children}</${tag}>` : children;
}

/** Null if `json` is not a TipTap document. */
export function richTextToHtml(json: unknown): string | null {
  if (typeof json !== 'string' || !json) return null;
  try {
    const doc = JSON.parse(json) as Node;
    return doc?.type === 'doc' ? render(doc, 0) : null;
  } catch {
    return null;
  }
}
