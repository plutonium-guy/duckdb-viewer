# DuckDB Viewer

A personal SQL workbench for local data files, running entirely in the browser.
Drop CSV, TSV, Parquet, JSON or NDJSON files in and query them with DuckDB SQL.
Nothing is uploaded: DuckDB runs as WebAssembly in a worker, and after the first
visit the app works offline.

## Use

- **Open files:** drag files anywhere onto the window, or use **+ Open file**. Each file becomes a view named after the file (`My Sales (2024).csv` → `my_sales_2024`). Files are read lazily from disk, so multi-GB files work.
- **Query:** write SQL in the editor and press **⌘↵ / Ctrl↵** (runs the selection if there is one, else everything). Multi-statement scripts run in order; the last statement's result is shown.
- **Results:** the first 100,000 rows load immediately; **Load next 100k** fetches more.
- **Cancel:** stops a running query. If it hasn't stopped after 3 s, **Force stop** restarts DuckDB and re-opens your files. Tables created with SQL are lost.
- **Export:** CSV or Parquet of the full result of the last (read-only) statement.
  - Chrome / Edge: you choose where to save. CSV streams to disk (any size). Parquet is built in memory first, so very large Parquet exports may fail.
  - Firefox / Safari: the file is built in memory and downloaded as `result.csv` / `result.parquet`; very large exports may run out of memory.
- **History:** the last 500 queries, newest first, in the sidebar.

Limits: the browser caps DuckDB at roughly 4 GB of working memory, so very large joins or sorts can fail with an out-of-memory error. DuckDB runs single-threaded.

## Develop

```bash
npm install
npm run dev          # http://localhost:5173 (downloads DuckDB extensions on first run)
npm test             # unit tests (Vitest)
npm run e2e          # browser tests (Playwright, Chromium)
npm run build        # production build in dist/
npm run e2e:prod     # offline/PWA tests against the production build
```

`npm run assets` downloads the DuckDB `json` and `parquet` extensions for the pinned
DuckDB version into `public/duckdb-ext/` (git-ignored). It runs automatically before
`dev`, `build` and `e2e`, and needs network access once. The app itself only ever
loads extensions from its own origin.

Notes on DuckDB-WASM behaviour this app relies on are in
`docs/superpowers/notes/api-findings.md`; the design is in `docs/superpowers/specs/`.
