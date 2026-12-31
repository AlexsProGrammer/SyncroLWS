// @vitest-environment node
/** Every text of the interface has a German translation with the same placeholders. */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import de from './de.json';

const root = resolve(__dirname, '..');

function keysOfSources(): Set<string> {
  const keys = new Set<string>();
  const files = (readdirSync(root, { recursive: true }) as string[]).filter(
    (f) => /\.tsx?$/.test(f) && !/\.test\./.test(f) && !f.startsWith('test'),
  );
  for (const file of files) {
    const source = ts.createSourceFile(file, readFileSync(join(root, file), 'utf8'), ts.ScriptTarget.Latest, true);
    const add = (e: ts.Expression): void => {
      if (ts.isStringLiteralLike(e)) keys.add(e.text);
      if (ts.isConditionalExpression(e)) {
        add(e.whenTrue);
        add(e.whenFalse);
      }
    };
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && /^(t|tr)$/.test(node.expression.getText()) && node.arguments[0]) {
        add(node.arguments[0]);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return keys;
}

const placeholders = (text: string): string[] => (text.match(/\{\{\w+\}\}/g) ?? []).sort();

describe('German', () => {
  const texts = de as Record<string, string>;

  it('has every text of the interface', () => {
    expect([...keysOfSources()].filter((key) => !(key in texts))).toEqual([]);
  });

  it('keeps the placeholders', () => {
    const wrong = Object.entries(texts).filter(
      ([key, value]) =>
        !/_(one|other)$/.test(key) && placeholders(key).join() !== placeholders(value).join(),
    );
    expect(wrong).toEqual([]);
  });
});
