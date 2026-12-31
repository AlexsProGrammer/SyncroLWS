# Licences

## Decisions (plan 06, 2026-12-31)

### D1: the canvas uses Excalidraw, not tldraw

Checked: the installed tldraw 5.0.1 and <https://github.com/tldraw/tldraw/blob/main/LICENSE.md>,
<https://tldraw.dev/community/license>, <https://tldraw.dev/pricing>.

| Question | tldraw |
|---|---|
| Key needed in production | Yes. The default licence allows development use only. |
| Watermark | Required with a hobby licence. Not stated for commercial licences. |
| Cost | No published price; on request. A hobby licence is at tldraw's discretion. |
| Fits GPL-3.0 | No, as we read it: tldraw must stay under its own terms, which restrict use. |

Excalidraw is under the MIT licence: no key, no cost, compatible with GPL-3.0.
Existing drawings are converted when a canvas is first opened.

### D2: SyncroLWS is GPL-3.0-only

`LICENSE`, `Cargo.toml` (said MIT before) and every `package.json` now agree.
`GPL-3.0-only` was chosen because the repository only had the licence text; change
it to `GPL-3.0-or-later` if later versions should be allowed.

## Third-party licences

`npm run vite:build -w desktop` writes `dist/THIRD-PARTY-LICENSES.txt`. Rust crates are
included only if `cargo` is installed where the build runs.

## Open

- This is not legal advice. **Have it checked by a lawyer before selling the product.**
- Fonts shipped with Excalidraw have their own licences (mostly OFL-1.1); check that list
  as part of the legal review.
- Versions up to 0.8.0 were built with tldraw.
