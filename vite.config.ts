import { defineConfig } from 'vitest/config';
import { VitePWA } from 'vite-plugin-pwa';
import type { Plugin } from 'vite';
import { resolve } from 'node:path';

/** Public URL used in canonical links, social tags, structured data and the sitemap. */
const SITE_URL = (process.env.SITE_URL ?? 'https://plutonium-guy.github.io/duckdb-viewer/').replace(/\/?$/, '/');
const PAGES = ['', 'about/'];

/** Fills __SITE_URL__ in the HTML pages and emits sitemap.xml. */
function seo(): Plugin {
  return {
    name: 'seo',
    transformIndexHtml: (html) => html.replaceAll('__SITE_URL__', SITE_URL),
    generateBundle() {
      const today = new Date().toISOString().slice(0, 10);
      const urls = PAGES.map((p) => `  <url><loc>${SITE_URL}${p}</loc><lastmod>${today}</lastmod></url>`).join('\n');
      this.emitFile({
        type: 'asset',
        fileName: 'sitemap.xml',
        source: `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`,
      });
    },
  };
}

export default defineConfig({
  // GitHub Pages serves the app under /<repo>/; set BASE_PATH there. Local dev and tests use '/'.
  base: process.env.BASE_PATH ?? '/',
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 4096,
    rollupOptions: { input: { main: resolve(__dirname, 'index.html'), about: resolve(__dirname, 'about/index.html') } },
  },
  optimizeDeps: { exclude: ['@duckdb/duckdb-wasm'] },
  plugins: [
    seo(),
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
        icons: [
          { src: 'icons/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' },
        ],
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
