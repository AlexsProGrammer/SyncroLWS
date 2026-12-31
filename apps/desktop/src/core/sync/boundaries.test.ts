// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('core/sync', () => {
  it('never asks for "the open workspace" while it works', () => {
    const offenders = readdirSync(__dirname)
      .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
      .filter((file) =>
        /import[^;]*\b(getWorkspaceDB|executeBatch)\b[^;]*;/.test(
          readFileSync(`${__dirname}/${file}`, 'utf8'),
        ),
      );
    expect(offenders).toEqual([]);
  });
});
