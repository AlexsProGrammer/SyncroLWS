/**
 * Fails if the built app names a host that is not listed here (plan 06, M24).
 * A new entry needs a reason: the app must not load anything from outside.
 * The Content Security Policy blocks such requests; this finds them earlier.
 *
 *   node scripts/check-external.mjs apps/desktop/dist
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const ALLOWED = [
  // XML namespaces and texts in comments, licences and error messages.
  'www.w3.org', 'github.com', 'gist.github.com', 'opensource.org', 'tldrlegal.com',
  'en.wikipedia.org', 'openjsf.org', 'engelschall.com', 'hertzen.com', 'html2canvas.hertzen.com',
  'jquery.org', 'lodash.com', 'underscorejs.org', 'www.phpied.com', 'www.myersdaily.org',
  'www.cs.cmu.edu', 'www.fpdf.org', 'reactjs.org', 'redux.js.org', 'redux-toolkit.js.org',
  'prosemirror.net', 'mermaid.js.org', 'langium.org', 'chevrotain.io', 'bit.ly',
  'jspdf.default.namespaceuri', 'cdnjs.cloudflare.com',
  // Excalidraw: links the user can click, and recognised embed addresses
  // (embedding is switched off).
  'docs.excalidraw.com', 'plus.excalidraw.com', 'libraries.excalidraw.com', 'app.excalidraw.com',
  'discord.gg', 'x.com', 'twitter.com', 'platform.twitter.com', 'reddit.com', 'embed.reddit.com',
  'youtube.com', 'www.youtube.com', 'player.vimeo.com', 'www.figma.com', 'giphy.com',
  // Excalidraw: services of its website, not used by the component.
  'json.excalidraw.com', 'oss-ai.excalidraw.com', 'oss-collab.excalidraw.com',
  'us-central1-excalidraw-room-persistence.cloudfunctions.net',
  'excalidraw-room-persistence.firebaseio.com',
  // Excalidraw's fallback if a font is missing locally; blocked by the CSP.
  'esm.sh',
  // Our own placeholders.
  'localhost', 'sync.example.com',
];

function* files(dir) {
  for (const name of readdirSync(dir)) {
    const file = path.join(dir, name);
    if (statSync(file).isDirectory()) yield* files(file);
    else if (/\.(js|css|html)$/.test(name)) yield file;
  }
}

const found = new Map();
for (const file of files(process.argv[2] ?? 'dist')) {
  const text = readFileSync(file, 'utf8');
  // Also addresses without a protocol, as CSS and HTML load them.
  const pattern = /(?:https?:|wss?:|url\(["']?|(?:src|href)=["'])\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+|localhost)/gi;
  for (const match of text.matchAll(pattern)) {
    const host = match[1].toLowerCase();
    if (!ALLOWED.includes(host)) found.set(host, file);
  }
}

if (found.size > 0) {
  console.error('External addresses in the build:');
  for (const [host, file] of found) console.error(`  ${host}  (${file})`);
  process.exit(1);
}
console.log('No unexpected external addresses.');
