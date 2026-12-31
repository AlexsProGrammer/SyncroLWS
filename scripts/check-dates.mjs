// `toISOString().slice(0, 10)` is the UTC date, not today's. Use `localDateKey`
// from `lib/date.ts`. A UTC date in a file name may stay: mark the line with
// `utc-date-ok`.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const PATTERN = /toISOString\(\)\s*\.(slice\(0,\s*10\)|substring\(0,\s*10\)|split\(['"]T['"]\))/;
const root = process.argv[2] ?? 'src';
const found = [];

for (const file of readdirSync(root, { recursive: true })) {
  if (!/\.tsx?$/.test(file) || /\.test\.tsx?$/.test(file)) continue;
  readFileSync(join(root, file), 'utf8')
    .split('\n')
    .forEach((line, i) => {
      if (PATTERN.test(line) && !line.includes('utc-date-ok')) found.push(`${join(root, file)}:${i + 1}`);
    });
}

if (found.length) {
  console.error(`UTC date used as a local date:\n  ${found.join('\n  ')}`);
  process.exit(1);
}
