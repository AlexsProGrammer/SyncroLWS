/**
 * Excalidraw loads its fonts from a CDN unless told otherwise. Must run before
 * its chunk is loaded. `vite.config.ts` copies the fonts to this path.
 */
// The tool registry is also loaded by tests without a window.
if (typeof window !== 'undefined') {
  (window as { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH = '/excalidraw/';
}

export {};
