import { defineConfig, devices } from '@playwright/test';

/** Runs against the production build (`npm run build` first) served by `vite preview`.
 *  Build and test with the same BASE_PATH (e.g. /duckdb-viewer/) to check the GitHub Pages layout. */
const base = process.env.BASE_PATH ?? '/';
const url = `http://localhost:4174${base}`;

export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: /(offline|seo)\.spec\.ts/,
  timeout: 120_000,
  reporter: 'line',
  projects: [{ name: 'prod', use: { ...devices['Desktop Chrome'], baseURL: url } }],
  webServer: [{ command: 'npx vite preview --port 4174 --strictPort', url, reuseExistingServer: false }],
});
