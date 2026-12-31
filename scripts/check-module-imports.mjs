// Tools are independent (docs/tool-interface.md):
//  - a module does not import from another module;
//  - nothing outside `modules/` imports a module, apart from the registry and
//    the pomodoro window in `main.tsx`;
//  - `index.ts` and `capabilities.ts` are loaded at start and must not import a view.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

const root = resolve(process.argv[2] ?? 'src');
const IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"]([^'"]+)['"]/g;
const VIEW = /(View|Dashboard)$/;
const found = [];

const moduleOf = (path) => {
  const parts = relative(root, path).split(sep);
  return parts[0] === 'modules' && parts.length > 1 ? parts[1] : null;
};

for (const file of readdirSync(root, { recursive: true })) {
  if (!/\.tsx?$/.test(file) || /\.test\.tsx?$/.test(file) || file.startsWith('test')) continue;
  const path = join(root, file);
  const own = moduleOf(path);
  const eager = own && /[\\/](index|capabilities)\.ts$/.test(path);
  const text = readFileSync(path, 'utf8');
  for (const match of text.matchAll(IMPORT)) {
    const spec = match[1];
    const target = spec.startsWith('@/')
      ? join(root, spec.slice(2))
      : spec.startsWith('.')
        ? resolve(dirname(path), spec)
        : null;
    if (!target) continue;
    const line = text.slice(0, match.index).split('\n').length;
    const other = moduleOf(target);
    const allowed = file === 'main.tsx' && other === 'pomodoro';
    if (other && other !== own && !allowed) {
      found.push(`${path}:${line} imports the module "${other}"`);
    }
    if (eager && VIEW.test(spec)) found.push(`${path}:${line} imports a view`);
  }
}

if (found.length) {
  console.error(`Module boundaries broken:\n  ${found.join('\n  ')}`);
  process.exit(1);
}
