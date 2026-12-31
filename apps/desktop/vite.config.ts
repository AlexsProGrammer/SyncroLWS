import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import fs from 'fs';
import { createRequire } from 'module';

/** Excalidraw's fonts, served and bundled by the app itself. */
function excalidrawFonts(): Plugin {
  const entry = createRequire(__filename).resolve('@excalidraw/excalidraw');
  const fonts = path.join(entry.slice(0, entry.lastIndexOf('dist') + 4), 'prod', 'fonts');
  const prefix = '/excalidraw/fonts/';
  let outDir = 'dist';
  return {
    name: 'excalidraw-fonts',
    configResolved: (config) => {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url?.split('?')[0] ?? '';
        if (!url.startsWith(prefix)) return next();
        const file = path.join(fonts, path.normalize(decodeURIComponent(url.slice(prefix.length))));
        if (!file.startsWith(fonts + path.sep) || !fs.existsSync(file)) return next();
        res.setHeader('Content-Type', 'font/woff2');
        fs.createReadStream(file).pipe(res);
      });
    },
    closeBundle() {
      fs.cpSync(fonts, path.join(outDir, 'excalidraw', 'fonts'), { recursive: true });
    },
  };
}

// https://vitejs.dev/config/
export default defineConfig(async () => ({
  plugins: [react(), excalidrawFonts()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  // Tauri expects a fixed dev server port
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      // Watch Rust source changes
      ignored: ['**/src-tauri/**'],
    },
  },
  // Prevent vite from obscuring Rust errors
  clearScreen: false,
  envPrefix: ['VITE_', 'TAURI_'],
  build: {
    // Tauri supports ES2021 in all platforms
    target: process.env['TAURI_PLATFORM'] === 'windows' ? 'chrome105' : 'safari13',
    minify: !process.env['TAURI_DEBUG'] ? 'esbuild' : false,
    sourcemap: !!process.env['TAURI_DEBUG'],
  },
}));
