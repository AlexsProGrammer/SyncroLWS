/**
 * Writes the licences of everything that is shipped into the build.
 *
 *   node scripts/third-party-licences.mjs apps/desktop/dist
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const lock = JSON.parse(readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
const entries = new Map();

for (const [location, info] of Object.entries(lock.packages)) {
  const dir = path.join(root, location);
  if (!location.includes('node_modules/') || info.dev || info.link || !existsSync(dir)) continue;
  const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const text = readdirSync(dir)
    .filter((f) => /^(licen[cs]e|copying|notice)/i.test(f))
    .map((f) => readFileSync(path.join(dir, f), 'utf8').trim())
    .join('\n\n');
  // Old packages use a `licenses` list.
  const licence =
    typeof pkg.license === 'string'
      ? pkg.license
      : (pkg.license?.type ?? pkg.licenses?.map((l) => l.type).join(' OR ') ?? 'unknown');
  entries.set(`${pkg.name} ${pkg.version}`, { licence, text });
}

// Rust crates of the desktop app, where cargo is installed.
try {
  const meta = JSON.parse(
    execFileSync('cargo', ['metadata', '--format-version', '1', '--locked'], {
      cwd: path.join(root, 'apps/desktop/src-tauri'),
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    }),
  );
  for (const crate of meta.packages) {
    if (crate.source) {
      entries.set(`${crate.name} ${crate.version} (Rust)`, { licence: crate.license ?? 'unknown', text: '' });
    }
  }
} catch {
  console.warn('[licences] cargo is not available: Rust crates are not listed.');
}

const out = [...entries]
  .sort(([a], [b]) => (a < b ? -1 : 1))
  .map(([name, { licence, text }]) => `${name}\nLicence: ${licence}\n${text ? `\n${text}\n` : ''}`)
  .join(`\n${'-'.repeat(72)}\n\n`);
writeFileSync(path.join(process.argv[2] ?? 'dist', 'THIRD-PARTY-LICENSES.txt'), out);
console.log(`[licences] ${entries.size} packages listed.`);
