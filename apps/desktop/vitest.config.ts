import path from 'node:path';
import { defineConfig } from 'vitest/config';

// Several date bugs only appear outside UTC, so tests always run in one zone.
process.env['TZ'] = 'Europe/Berlin';

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@syncrohws/shared-types': path.resolve(__dirname, '../../packages/shared-types/src/index.ts'),
    },
  },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
    setupFiles: ['src/test/setup.ts'],
    // Without this the rrule import inside FullCalendar fails.
    server: { deps: { inline: [/fullcalendar/, /rrule/] } },
  },
});
