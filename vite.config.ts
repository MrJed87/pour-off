import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: './',
  optimizeDeps: {
    // The polyfill fetches its stylesheet relative to its own module URL, so
    // it must be served from node_modules (dev) or next to its chunk (build,
    // via the plugin below), not from Vite's pre-bundle cache.
    exclude: ['input-switch-polyfill'],
  },
  plugins: [
    react(),
    {
      name: 'emit-input-switch-polyfill-css',
      generateBundle() {
        const cssPath = path.resolve(
          'node_modules/input-switch-polyfill/input-switch-polyfill.css',
        );
        if (fs.existsSync(cssPath)) {
          this.emitFile({
            type: 'asset',
            fileName: 'assets/input-switch-polyfill.css',
            source: fs.readFileSync(cssPath, 'utf-8'),
          });
        }
      },
    },
  ],
  build: {
    target: 'esnext',
  },
  define: {
    global: 'globalThis',
  },
});
