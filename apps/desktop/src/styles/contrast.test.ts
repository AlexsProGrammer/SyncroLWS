// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(resolve(__dirname, 'globals.css'), 'utf8');

function theme(selector: ':root' | '.dark'): Record<string, [number, number, number]> {
  const block = css.slice(css.indexOf(`  ${selector} {`)).split('}')[0]!;
  return Object.fromEntries(
    [...block.matchAll(/--([\w-]+): ([\d.]+) ([\d.]+)% ([\d.]+)%;/g)].map((m) => [
      m[1]!,
      [Number(m[2]), Number(m[3]) / 100, Number(m[4]) / 100],
    ]),
  );
}

function luminance([h, s, l]: [number, number, number]): number {
  const channel = (n: number): number => {
    const k = (n + h / 30) % 12;
    const c = l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(8) + 0.0722 * channel(4);
}

const PAIRS = [
  ['foreground', 'background'],
  ['muted-foreground', 'background'],
  ['muted-foreground', 'muted'],
  ['muted-foreground', 'card'],
  ['accent-foreground', 'accent'],
  ['primary-foreground', 'primary'],
  ['destructive', 'background'],
  ['destructive-foreground', 'destructive'],
] as const;

describe.each([':root', '.dark'] as const)('contrast of %s', (selector) => {
  const colours = theme(selector);

  it.each(PAIRS)('%s on %s is at least 4.5:1', (front, back) => {
    const [a, b] = [luminance(colours[front]!), luminance(colours[back]!)].sort((x, y) => y - x);
    expect((a! + 0.05) / (b! + 0.05)).toBeGreaterThanOrEqual(4.5);
  });
});
