import { defineConfig } from 'vitest/config';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  // GitHub Pages serves the app under /<repo>/; set BASE_PATH there. Local dev and tests use '/'.
  base: process.env.BASE_PATH ?? '/',
  build: { target: 'es2022', chunkSizeWarningLimit: 4096 },
  optimizeDeps: { exclude: ['@duckdb/duckdb-wasm'] },
  plugins: [
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: 'auto',
      includeAssets: ['icons/icon.svg'],
      manifest: {
        name: 'DuckDB Viewer',
        short_name: 'DuckDB',
        description: 'Query local CSV, Parquet and JSON files with SQL, offline.',
        display: 'standalone',
        background_color: '#14161a',
        theme_color: '#14161a',
        icons: [{ src: 'icons/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
      },
      workbox: {
        // DuckDB's wasm (~40 MB) and the self-hosted extensions must be precached for offline use.
        globPatterns: ['**/*.{js,css,html,wasm,svg,png,webmanifest}'],
        // Every target browser supports wasm exceptions, so only the EH build is precached; the MVP
        // build and its extensions stay on the server for the rare browser that needs them.
        globIgnores: ['**/duckdb-mvp*.wasm', '**/duckdb-browser-mvp*.js', '**/wasm_mvp/**'],
        maximumFileSizeToCacheInBytes: 64 * 1024 * 1024,
        clientsClaim: true,
        skipWaiting: true,
        navigateFallback: 'index.html',
      },
    }),
  ],
  test: { include: ['tests/unit/**/*.test.ts'], environment: 'node' },
});
