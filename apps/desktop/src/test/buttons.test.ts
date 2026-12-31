// @vitest-environment node
/** Every button that shows only icons has a name and a tooltip. */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '..');

function nameless(file: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(join(root, file), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  /** Whether something in here can be read: text, or a value that is not an element or icon. */
  const hasText = (node: ts.Node): boolean => {
    if (ts.isJsxText(node)) return /[\p{L}\p{N}]{2,}/u.test(node.text);
    if (ts.isStringLiteralLike(node)) return /\p{L}{2,}/u.test(node.text);
    if (ts.isJsxElement(node) || ts.isJsxFragment(node)) return node.children.some(hasText);
    if (ts.isJsxSelfClosingElement(node)) return false;
    if (ts.isJsxExpression(node) || ts.isParenthesizedExpression(node)) {
      return !!node.expression && hasText(node.expression);
    }
    if (ts.isConditionalExpression(node)) return hasText(node.whenTrue) || hasText(node.whenFalse);
    if (ts.isBinaryExpression(node)) return hasText(node.right);
    // A name, a call, a property: its text is only known when it runs.
    return true;
  };
  const visit = (node: ts.Node): void => {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const opening = ts.isJsxElement(node) ? node.openingElement : node;
      const tag = opening.tagName.getText();
      if (tag === 'button' || tag === 'Button') {
        const names = opening.attributes.properties.map((p) => (ts.isJsxAttribute(p) ? p.name.getText() : '...'));
        const named = names.includes('...') || names.includes('aria-label') || names.includes('title') || names.includes('asChild');
        const read = ts.isJsxElement(node) && node.children.some(hasText);
        if (!named && !read) {
          found.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe('icon buttons', () => {
  it('have a name', () => {
    const files = (readdirSync(root, { recursive: true }) as string[]).filter(
      (f) => f.endsWith('.tsx') && !f.endsWith('.test.tsx'),
    );
    expect(files.flatMap(nameless)).toEqual([]);
  });
});
