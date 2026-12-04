import { defineConfig } from 'vitest/config';

export default defineConfig({
  build: { target: 'es2022' },
  optimizeDeps: { exclude: ['@duckdb/duckdb-wasm'] },
  test: { include: ['tests/unit/**/*.test.ts'], environment: 'node' },
});
