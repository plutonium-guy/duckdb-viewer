# DuckDB Viewer — Design

Date: 2026-12-04
Status: Draft, awaiting owner approval

## Intent

A personal, browser-based SQL workbench for local data files. The owner (a developer comfortable with SQL) drops CSV / Parquet / JSON files into a tab and queries them with DuckDB SQL. Everything runs client-side via DuckDB-WASM: no server, no upload, works offline. The point is to replace the "open a terminal, start duckdb CLI, type paths" loop with something faster and more visual, while keeping data private.

**Audience:** one user, the owner. SQL editor is the primary surface; no hand-holding for non-SQL users.

## Goals

- Open local CSV, TSV, Parquet, JSON, NDJSON files by drag-and-drop or file picker.
- Handle multi-GB files without copying them into memory (lazy reads from the `File` handle).
- Write and run DuckDB SQL in a proper editor with highlighting and schema-aware autocomplete.
- See results in a fast, virtualized grid with row count and timing.
- Export results to CSV or Parquet.
- Keep a query history across reloads.
- Load fast and work offline after first visit (installable PWA).

## Non-goals

- Charts / visualization.
- Editing or writing back to source files.
- Multi-user, sharing, links, collaboration.
- Remote sources (HTTP URLs, S3, GCS).
- Point-and-click query builder for non-SQL users.
- Persisting opened files across reloads (deferred; see Future).
- Large-export streaming on Firefox/Safari (no File System Access API).
- Multi-threaded DuckDB.

## Anti-goals (would be failure even if it "works")

- Slow startup: heavy framework or editor that makes the page take seconds to become usable.
- Copying whole files into WASM memory (breaks on large files, defeats the purpose).
- Any network call carrying user data. After the app shell loads, the only network traffic allowed is fetching the app's own static assets.
- UI jank while a query runs (main thread blocked).

## Constraints

- Browser WASM memory ceiling ≈ 4 GB. Large joins/sorts may OOM; surface DuckDB's error clearly rather than crash.
- Single-threaded DuckDB-WASM bundle (MVP or EH), so no `SharedArrayBuffer` / COOP-COEP headers needed. Must be hostable as plain static files.
- Target browsers: current Chrome, Firefox, Safari (desktop). Mobile not a target.

## Approaches considered

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | Vite + TypeScript, no UI framework. DuckDB-WASM, CodeMirror 6 + `@codemirror/lang-sql`, lightweight virtualized grid (hand-rolled or small lib). | Small bundle, fast startup, few deps. More hand-written UI. |
| B | Vite + React + Monaco + Glide Data Grid. | Richer editor/grid out of box; ~10 MB+ first load, more upkeep. |
| C | Tauri desktop + native DuckDB. | No memory cap, threads; abandons browser/WASM, against the intent. |
| — (rejected) | Rust → WASM wrapping DuckDB. | Rust `duckdb` crate doesn't target wasm32; `@duckdb/duckdb-wasm` already is the right tool. |

Owner picked **A** because a SQL-first personal tool values startup speed and simplicity over editor richness.

## Design (decided)

### Layout

```
┌─────────────┬──────────────────────────────────────────┐
│ FILES       │  SQL editor (CodeMirror 6)               │
│ ▸ sales     │                                          │
│   id INT    │               [▶ Run  ⌘↵]                │
│ ▸ users     ├──────────────────────────────────────────┤
│             │ results grid        rows · time · export │
│ + drop file │                                          │
│ HISTORY     │                                          │
└─────────────┴──────────────────────────────────────────┘
```

Sidebar (files + schema, history) on the left; editor top-right; results bottom-right. Drop zone is the whole window.

### Files → tables

- On drop/pick: `db.registerFileHandle(name, file, DuckDBDataProtocol.BROWSER_FILEREADER, true)` so DuckDB reads lazily from the `File`.
- Create a **view** named from the file's base name, sanitized to a valid identifier (lowercase, non-alnum → `_`, prefix `t_` if it starts with a digit, suffix `_2`, `_3` on collision).
  - `.csv` / `.tsv` → `read_csv_auto(...)` (TSV with `delim='\t'`)
  - `.parquet` → `read_parquet(...)`
  - `.json` / `.ndjson` / `.jsonl` → `read_json_auto(...)`
  - Unknown extension → error toast, not registered.
- Sidebar shows the **whole catalog** (all tables + views from `information_schema`, refreshed after every query and every file add/remove), so `CREATE TABLE x AS ...` results appear too. File-backed views are marked with a file icon. *(builder-check call)*
- Expand/collapse per table; click table or column name inserts it at the editor cursor. Remove (×) on a file-backed view runs `DROP VIEW ... CASCADE`-equivalent (DuckDB has no CASCADE on views: drop the view; dependent views will error on next use, which is acceptable) and unregisters the file. *(builder-check call)*

### Editor

- CodeMirror 6, `@codemirror/lang-sql` with a DuckDB-flavored dialect (`StandardSQL` keywords + common DuckDB functions/keywords).
- Autocomplete schema built from registered views and their columns; refreshed whenever files are added/removed.
- ⌘↵ / Ctrl↵: run selection if non-empty, else the whole buffer.
- Editor contents persisted to `localStorage` on change (debounced) so a reload doesn't lose the draft.

### Execution

- DuckDB-WASM runs in its own Web Worker (default `AsyncDuckDB` setup), so the UI stays responsive.
- One connection. Queries run one at a time; Run button shows a running state and is disabled while busy.
- Results streamed via `conn.send(sql, true)` (`allowStreamResult = true`; the default `false` materializes the full result in the worker first).
- **Cancel:** see Cancel section. Fetch up to **100,000 rows** initially; if more remain, show "Load next 100k". Total row count shown when known (when the stream is exhausted), otherwise "100,000+".
- Timing: wall-clock from submit to first batch, plus total.
- Errors: DuckDB error message shown inline above the grid in a red panel; the grid clears.
- Multiple statements: `send` accepts exactly one statement. Split the script with DuckDB's own parser (`conn.extractStatements` / `extractStatements` on the connection) rather than naive `;` splitting; run all but the last with `conn.query`, then `send(last, true)` for the displayed result. *(builder-check call)*

### Cancel

**Owner decision: soft cancel + escalating force stop.**

- Cancel button calls `conn.cancelSent()` and, if batches are streaming, stops reading the stream.
- If the query hasn't stopped within **3 s**, the button turns into **Force stop**. Force stop terminates the worker, starts a fresh `AsyncDuckDB`, re-registers every opened file (the app keeps the `File` objects) and recreates their views. A notice says that tables/views created with SQL were lost.
- Statements run via `conn.query()` (the non-final statements of a script) can only be force-stopped.

Facts: `conn.cancelSent()` only cancels a `send`-started query still executing; `conn.query()` is not cancellable; once execution finished and batches are streaming, "cancel" = stop reading. A guaranteed hard stop requires terminating and restarting the worker.

### Results grid

- Virtualized rows (render only visible rows + buffer) and fixed row height; handles 100k+ rows smoothly.
- Columns: header shows name + type; resizable widths; horizontally scrollable.
- Cell formatting: numbers right-aligned with locale grouping; NULL shown as a dimmed `NULL`; long strings truncated with full value on hover (title) and copy on double-click; dates/timestamps ISO; nested types (LIST/STRUCT/MAP) as compact JSON.
- No client-side sorting/filtering — that's what SQL is for.

### Export

- **CSV / Parquet:** re-run only the **last statement** of the last successful run as `COPY (<stmt>) TO 'result.<ext>' (FORMAT <fmt>)` into DuckDB's virtual FS, read the buffer with `copyFileToBuffer`, trigger a download, then drop the virtual file. Exports the **full** result, not just loaded rows.
- Export enabled only when that last statement is a read-only query (starts with `SELECT`, `WITH`, `FROM`, `VALUES`, `TABLE`, `DESCRIBE`, `SUMMARIZE`, `SHOW`, `PIVOT`, `UNPIVOT`); otherwise the buttons are disabled with a tooltip. Re-running earlier statements is never done (avoids repeating side effects). *(builder-check call)*
- **Large exports (owner decision: stream to disk):**
  - **Chromium (Chrome/Edge):** `showSaveFilePicker()` first, then write without holding the whole file in memory.
    - Preferred: register the picked `FileSystemFileHandle` with DuckDB (`DuckDBDataProtocol.BROWSER_FSACCESS`) and let `COPY ... TO` write straight to it. Builder must verify the pinned duckdb-wasm version supports writes through this protocol.
    - Fallback if it doesn't: **CSV** = stream Arrow batches from `send(stmt, true)`, serialize each batch to CSV text, write via `FileSystemWritableFileStream`. **Parquet** = in-memory `COPY` path with a warning that very large Parquet exports may run out of memory.
  - **Firefox / Safari:** in-memory `COPY` + `copyFileToBuffer` + download. OOM surfaces as a clear error suggesting Chrome for large exports.
  - Export shows progress (rows written) and can be cancelled.

### History

- Every successfully executed query (text, timestamp, row count, duration) appended to IndexedDB. Cap at 500 entries, oldest evicted.
- Sidebar History list shows newest first, first line of SQL truncated. Click loads it into the editor (replaces buffer). No dedupe beyond skipping an exact repeat of the previous entry.

### Offline / PWA

- `vite-plugin-pwa` with a service worker precaching the app shell **and** the DuckDB-WASM `.wasm` + worker files (served from the app's own origin, not a CDN).
- **Extensions:** any DuckDB extension not statically linked in the chosen bundle (likely `json`; possibly `icu`, `parquet` depending on version) must be self-hosted: copy the `.duckdb_extension.wasm` files into the build, precache them, and set `custom_extension_repository` to the app's own origin. Autoloading from `extensions.duckdb.org` is forbidden (anti-goal: no third-party network). Builder verifies which extensions the pinned duckdb-wasm version needs. *(builder-check call)*
- Web app manifest so it's installable.

### Project location & stack

- Path: `/Volumes/external_storage/abcd/duckdb-viewer/`
- Vite + TypeScript (strict). Package manager: npm.
- Deps: `@duckdb/duckdb-wasm`, `apache-arrow` (**peer dependency**: install explicitly at the version duckdb-wasm expects, or Arrow `instanceof` checks break), `codemirror`, `@codemirror/lang-sql`, `vite-plugin-pwa`.
- Styling: plain CSS with CSS variables; dark theme default, follows `prefers-color-scheme`.

## Left to the builder

- Module structure and file layout inside `src/`.
- Grid implementation details (hand-rolled vs. a tiny virtual-list lib), as long as it meets the performance bar and stays small.
- Exact DuckDB keyword/function list for autocomplete.
- Visual styling details, icons, spacing.
- Test framework choice (Vitest is natural with Vite) and what to test; DuckDB-in-worker integration may need a browser runner (Playwright) or a Node build of duckdb-wasm.
- Pane resizing (nice-to-have; fixed proportions acceptable for v1).

## Future (explicitly deferred)

- Persist opened files across reloads via File System Access API handles in IndexedDB (Chromium only).
- Multi-threaded DuckDB with COOP/COEP headers.
- Multiple editor tabs / saved named queries.
- Simple charts on results.
- Remote URL / S3 sources.
