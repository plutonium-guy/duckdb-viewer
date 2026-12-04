import { defineConfig, devices } from '@playwright/test';

/** Runs against the production build (`npm run build` first) served by `vite preview`. */
export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: /offline\.spec\.ts/,
  timeout: 120_000,
  reporter: 'line',
  projects: [{ name: 'prod', use: { ...devices['Desktop Chrome'], baseURL: 'http://localhost:4174' } }],
  webServer: [{ command: 'npx vite preview --port 4174 --strictPort', url: 'http://localhost:4174', reuseExistingServer: false }],
});
