# DuckDB Viewer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A personal, offline, browser-only SQL workbench: drop CSV/TSV/Parquet/JSON files, query them with DuckDB-WASM in a CodeMirror editor, view results in a virtualized grid, export, keep history.

**Architecture:** Vite + strict TypeScript, no UI framework. An `Engine` class owns the DuckDB-WASM worker, the connection and the registry of opened files; pure modules handle naming, statement splitting, formatting and CSV serialization; thin UI modules (editor, sidebar, grid, toolbar) are wired together in `main.ts`. Unit tests (Vitest) cover pure logic; Playwright e2e tests drive the real app in Chromium for everything that touches DuckDB.

**Tech Stack:** Vite, TypeScript (strict), `@duckdb/duckdb-wasm`, `apache-arrow` (peer dep), `codemirror` + `@codemirror/lang-sql`, `vite-plugin-pwa`, Vitest + `fake-indexeddb`, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-04-duckdb-viewer-design.md`

## Global Constraints

- Project root: `/Volumes/external_storage/abcd/duckdb-viewer/`. npm. TypeScript `strict: true`.
- No network calls carrying user data; after the shell loads, only same-origin static assets may be fetched. No CDN for DuckDB bundles or extensions; never autoload from `extensions.duckdb.org`.
- Never copy a whole input file into WASM memory: register with `DuckDBDataProtocol.BROWSER_FILEREADER`, `directIO = true`.
- DuckDB runs in a Web Worker (`AsyncDuckDB`); the main thread is never blocked by a query.
- Single-threaded bundle; must work as plain static files with no COOP/COEP headers.
- `apache-arrow` installed explicitly at the version `@duckdb/duckdb-wasm` declares as peer dependency.
- Initial fetch and each "Load next" page: **100,000 rows**. Row count shows `100,000+` until the stream is exhausted.
- Force-stop escalation after **3 s**. History cap **500** entries.
- Read-only prefixes enabling export: `SELECT`, `WITH`, `FROM`, `VALUES`, `TABLE`, `DESCRIBE`, `SUMMARIZE`, `SHOW`, `PIVOT`, `UNPIVOT`.
- Dark theme default, follows `prefers-color-scheme`. Plain CSS with CSS variables.
- Target: desktop Chrome, Firefox, Safari. E2E runs in Chromium (+ Firefox for the in-memory export path).

## Review Focus

1. **Awkward file names** (`My Sales (2024).csv`, `2024.csv`, `données.csv`, two files both named `sales.csv`) → each gets a valid, unique view name; queries against it work. *Test in Task 2 and Task 4.*
2. **Scripts with no final result set** (`CREATE TABLE t AS SELECT 1;` alone, or a final `SET ...`) → grid shows "OK · 0 rows", no crash, export disabled. *Test in Task 9.*
3. **Semicolons and comment markers inside strings / quoted identifiers** (`SELECT 'a;b' AS "x;--y"; SELECT 2`) → split into exactly 2 statements. *Test in Task 3.*
4. **BIGINT / HUGEINT / DECIMAL / nested / BLOB / NULL values** → rendered without throwing (Arrow yields `bigint`, `JSON.stringify` throws on it). *Test in Task 6.*
5. **Duplicate result column names** (`SELECT 1 AS a, 2 AS a`) → both columns shown with correct values (rows are positional arrays, never objects keyed by name). *Test in Task 5.*

---

## File Structure

```
duckdb-viewer/
  index.html
  package.json, tsconfig.json, vite.config.ts, playwright.config.ts
  public/            icons, (copied) duckdb extensions/
  scripts/copy-duckdb-assets.mjs   copies extension .wasm files into public/ at build
  src/
    main.ts               wiring only
    styles.css
    db/engine.ts          Engine: worker lifecycle, files, catalog, run, cancel, restart
    db/naming.ts          viewNameFor, readerSql, extOf
    db/statements.ts      splitStatements, isReadOnly
    db/types.ts           shared types
    ui/editor.ts          CodeMirror wrapper
    ui/sidebar.ts         catalog tree + history list
    ui/grid.ts            virtualized results grid
    ui/format.ts          formatCell
    ui/toolbar.ts         run/cancel/force-stop, status line, export buttons, error panel
    ui/toast.ts
    export/csv.ts         batchToCsv
    export/exporter.ts    exportResult
    history/store.ts      HistoryStore (IndexedDB)
  tests/unit/*.test.ts
  tests/e2e/*.spec.ts
  tests/fixtures/  sales.csv, people.tsv, users.parquet, events.ndjson, broken.csv
  docs/superpowers/notes/api-findings.md
```

## Shared types (`src/db/types.ts`, created in Task 1)

```ts
export type SupportedExt = 'csv' | 'tsv' | 'parquet' | 'json' | 'ndjson' | 'jsonl';
export interface FileEntry { file: File; viewName: string; ext: SupportedExt }
export interface ColumnInfo { name: string; type: string }          // type = DuckDB type string
export interface CatalogTable { name: string; kind: 'table' | 'view'; fromFile: boolean; columns: ColumnInfo[] }
export interface Page { rows: unknown[][]; done: boolean }          // positional rows
export interface RunHandle {
  columns: ColumnInfo[];            // [] when the last statement returns no result set
  lastStatement: string;
  firstResultMs: number;            // submit → first batch
  fetch(maxRows: number): Promise<Page>;
}
export class UnsupportedFileError extends Error {}
export class QueryCancelledError extends Error {}
```

---

### Task 1: Scaffold, toolchain, and API spike

**Files:**
- Create: `package.json`, `tsconfig.json`, `vite.config.ts`, `playwright.config.ts`, `index.html`, `src/main.ts`, `src/styles.css`, `src/db/types.ts`, `src/db/engine.ts` (boot only), `tests/e2e/boot.spec.ts`, `tests/fixtures/*`, `docs/superpowers/notes/api-findings.md`, `.gitignore`

**Interfaces:**
- Produces: `Engine.create(): Promise<Engine>`; in dev builds `window.__engine` is set to the live `Engine` (test hook, guarded by `import.meta.env.DEV`). `npm run test` (Vitest), `npm run e2e` (Playwright against `vite dev`), `npm run build`.

- [ ] **Step 1:** `git init` in the project root; Vite `vanilla-ts` scaffold; install deps listed in Tech Stack. Pin `apache-arrow` to duckdb-wasm's peer range (read it from `node_modules/@duckdb/duckdb-wasm/package.json`).
- [ ] **Step 2:** Create fixtures with the duckdb CLI (or any tool): `sales.csv` (columns `id INT, region VARCHAR, amount DOUBLE`, 5 rows, regions APAC/EU), `people.tsv` (3 rows), `users.parquet` (3 rows incl. a `BIGINT` and a `LIST` column), `events.ndjson` (3 rows incl. a nested object), `broken.csv` (row 3 has an unterminated quote).
- [ ] **Step 3: Write the failing e2e test** `tests/e2e/boot.spec.ts`:

```ts
test('engine boots and answers a query', async ({ page }) => {
  await page.goto('/');
  const v = await page.evaluate(async () => {
    const h = await (window as any).__engine.run('SELECT 42 AS answer');
    return (await h.fetch(10)).rows;
  });
  expect(v).toEqual([[42]]);
});
```

- [ ] **Step 4:** Run `npm run e2e -- boot` → FAIL (`__engine` undefined).
- [ ] **Step 5:** Implement `Engine.create()` using `duckdb.selectBundle` with bundle URLs imported via Vite `?url` (same origin), `new AsyncDuckDB(logger, worker)`, `instantiate`, one `connect()`. Minimal `run()` that sends a single statement with `send(sql, true)` and a `fetch` that reads batches into positional rows. Disable extension autoload from the default repository (`SET autoinstall_known_extensions=false`, `autoload_known_extensions` pointed at the custom repo once Task 11 lands).
- [ ] **Step 6:** Run `npm run e2e -- boot` → PASS.
- [ ] **Step 7: Spike** — in a throwaway e2e or the devtools console, answer and record in `docs/superpowers/notes/api-findings.md`:
  1. Which of `json`, `parquet`, `icu` are statically linked in the selected bundle (`SELECT extension_name, loaded FROM duckdb_extensions()`; try `read_json_auto` and `read_parquet` with network blocked).
  2. Does the connection expose a statement-extraction API (e.g. `extractStatements`)? If yes, does it return statement texts or only prepared handles?
  3. Can `COPY ... TO` write to a `FileSystemFileHandle` registered with `DuckDBDataProtocol.BROWSER_FSACCESS` (Chromium)?
  4. Does `conn.cancelSent()` exist on the pinned version and what does it return?

  Tasks 3, 10 and 11 branch on these answers; each names its branch.
- [ ] **Step 8: Commit** `chore: scaffold duckdb-viewer with engine boot and API findings`.

---

### Task 2: File naming and reader SQL

**Files:** Create `src/db/naming.ts`; Test `tests/unit/naming.test.ts`

**Interfaces:**
- Produces: `extOf(fileName: string): SupportedExt | null`; `viewNameFor(fileName: string, taken: ReadonlySet<string>): string`; `readerSql(ext: SupportedExt, registeredName: string): string`

- [ ] **Step 1: Write failing tests:**

```ts
expect(viewNameFor('Sales.csv', new Set())).toBe('sales');
expect(viewNameFor('My Sales (2024).csv', new Set())).toBe('my_sales_2024');
expect(viewNameFor('2024.csv', new Set())).toBe('t_2024');
expect(viewNameFor('données.csv', new Set())).toBe('donn_es');
expect(viewNameFor('sales.csv', new Set(['sales']))).toBe('sales_2');
expect(viewNameFor('sales.csv', new Set(['sales', 'sales_2']))).toBe('sales_3');
expect(viewNameFor('archive.tar.parquet', new Set())).toBe('archive_tar');
expect(viewNameFor('select.csv', new Set())).toBe('t_select');
expect(extOf('a.JSONL')).toBe('jsonl');
expect(extOf('a.xlsx')).toBeNull();
expect(readerSql('tsv', 'f.tsv')).toBe("read_csv_auto('f.tsv', delim='\\t')");
expect(readerSql('parquet', "o'brien.parquet")).toBe("read_parquet('o''brien.parquet')");
expect(readerSql('ndjson', 'e.ndjson')).toBe("read_json_auto('e.ndjson')");
```

  Rules: lowercase; runs of non `[a-z0-9]` → single `_`; trim leading/trailing `_`; empty → `t`; leading digit or a SQL reserved word (`select, from, where, table, view, order, group, limit, join, on, as`) → prefix `t_`; collision → `_2`, `_3`, …

- [ ] **Step 2:** Run `npx vitest run naming` → FAIL.
- [ ] **Step 3:** Implement the three functions. Single quotes in file names are doubled in `readerSql`.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5: Commit** `feat: view naming and reader SQL for dropped files`.

---

### Task 3: Statement splitting and read-only check

**Files:** Create `src/db/statements.ts`; Test `tests/unit/statements.test.ts`

**Interfaces:**
- Produces: `splitStatements(sql: string): string[]` (trimmed, non-empty, no trailing `;`); `isReadOnly(stmt: string): boolean`

**Branch (from api-findings #2):** if DuckDB exposes statement extraction that returns texts, `Engine` uses it and `splitStatements` is the fallback used only when it is absent; tests still apply. If not, `splitStatements` is the implementation (record this deviation from the spec's "DuckDB's own parser" in api-findings).

- [ ] **Step 1: Write failing tests:**

```ts
expect(splitStatements('SELECT 1; SELECT 2;')).toEqual(['SELECT 1', 'SELECT 2']);
expect(splitStatements(`SELECT 'a;b' AS "x;--y"; SELECT 2`)).toEqual([`SELECT 'a;b' AS "x;--y"`, 'SELECT 2']);
expect(splitStatements("SELECT 'it''s;'")).toEqual(["SELECT 'it''s;'"]);
expect(splitStatements('SELECT 1 -- c;\n; SELECT 2')).toEqual(['SELECT 1 -- c;', 'SELECT 2']);
expect(splitStatements('/* a; */ SELECT 1')).toEqual(['/* a; */ SELECT 1']);
expect(splitStatements('SELECT $$a;b$$')).toEqual(['SELECT $$a;b$$']);
expect(splitStatements(' ; ;\n')).toEqual([]);
expect(isReadOnly('  -- note\n select 1')).toBe(true);
expect(isReadOnly('WITH x AS (SELECT 1) SELECT * FROM x')).toBe(true);
expect(isReadOnly('from sales')).toBe(true);
expect(isReadOnly('CREATE TABLE t AS SELECT 1')).toBe(false);
expect(isReadOnly('COPY t TO \'x.csv\'')).toBe(false);
```

  `isReadOnly`: strip leading whitespace and comments, take first keyword case-insensitively, check against the Global Constraints list.

- [ ] **Step 2:** Run `npx vitest run statements` → FAIL.
- [ ] **Step 3:** Implement as a single-pass scanner with states: normal, `'…'` (with `''` escape), `"…"` (with `""`), `$tag$…$tag$`, `-- …\n`, `/* … */`.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5: Commit** `feat: SQL statement splitter and read-only detection`.

---

### Task 4: Engine — files and catalog

**Files:** Modify `src/db/engine.ts`; Test `tests/e2e/engine-files.spec.ts`

**Interfaces:**
- Consumes: `extOf`, `viewNameFor`, `readerSql` (Task 2).
- Produces on `Engine`:
  - `addFile(file: File): Promise<FileEntry>` — throws `UnsupportedFileError` for unknown ext.
  - `removeFile(viewName: string): Promise<void>` — `DROP VIEW IF EXISTS`, `dropFile`.
  - `files(): readonly FileEntry[]`
  - `catalog(): Promise<CatalogTable[]>` — from `information_schema.tables` + `.columns`, schema `main`, ordered by name; `fromFile` true for names in the file registry.

- [ ] **Step 1: Write failing e2e tests** (use `page.setInputFiles` on a hidden `<input type=file id="file-input">` added to `index.html`, which calls `__engine.addFile` in dev — the real UI hookup comes in Task 9):
  - add `sales.csv` → `catalog()` contains `{name:'sales', kind:'view', fromFile:true}` with columns `id, region, amount`; `SELECT count(*) FROM sales` → `5`.
  - add `sales.csv` twice → second view `sales_2`, both queryable.
  - add `people.tsv`, `users.parquet`, `events.ndjson` → each `SELECT count(*)` = `3`.
  - add a `.xlsx` → rejects with `UnsupportedFileError`.
  - `run('CREATE TABLE t AS SELECT 1 x')` then `catalog()` → contains `{name:'t', kind:'table', fromFile:false}`.
  - `removeFile('sales')` → not in catalog; `SELECT * FROM sales` rejects.
- [ ] **Step 2:** Run `npm run e2e -- engine-files` → FAIL.
- [ ] **Step 3:** Implement. `registerFileHandle(entry.viewName + '.' + ext, file, DuckDBDataProtocol.BROWSER_FILEREADER, true)` (registered name derived from view name so two `sales.csv` files don't clash), then `CREATE VIEW "<view>" AS SELECT * FROM <readerSql>`. If view creation fails (e.g. unreadable file), unregister and rethrow.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5: Commit** `feat: engine file registration and catalog`.

---

### Task 5: Engine — running scripts and streaming pages

**Files:** Modify `src/db/engine.ts`; Test `tests/e2e/engine-run.spec.ts`

**Interfaces:**
- Consumes: `splitStatements` (or DuckDB extraction per api-findings #2).
- Produces: `Engine.run(sql: string): Promise<RunHandle>` — runs all but the last statement with `conn.query`, the last with `conn.send(last, true)`; rejects with DuckDB's error message on failure; `RunHandle.fetch(n)` returns up to `n` positional rows, `done: true` once the stream ends. `busy: boolean` getter; `run` while busy rejects with `Error('busy')`.

- [ ] **Step 1: Write failing e2e tests:**
  - `run('SELECT 1 AS a, 2 AS a')` → `columns` `[{name:'a',…},{name:'a',…}]`, rows `[[1,2]]`. *(Review Focus 5)*
  - `run('CREATE TABLE t AS SELECT range AS i FROM range(250000); SELECT i FROM t ORDER BY i')` → `fetch(100000)` returns 100000 rows, `done:false`; three more fetches yield 100000, 50000 `done:true`, then `[]` `done:true`.
  - `run('CREATE TABLE u AS SELECT 1')` → `columns: []`, `fetch` → `{rows:[], done:true}`. *(Review Focus 2)*
  - `run('SELEC 1')` → rejects with message containing `syntax error`.
  - After a failing run, `run('SELECT 1')` succeeds (engine stays usable).
  - Query on `broken.csv` view → rejects with a DuckDB CSV error, engine stays usable.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. Convert Arrow batches to positional rows via `batch.getChildAt(i).get(r)` per column (keep raw values; formatting is Task 6). Leftover rows of a batch beyond `n` are buffered for the next `fetch`. Record `firstResultMs` with `performance.now()`.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5: Commit** `feat: engine script execution with streamed paging`.

---

### Task 6: Cell formatting

**Files:** Create `src/ui/format.ts`; Test `tests/unit/format.test.ts`

**Interfaces:**
- Produces: `formatCell(value: unknown, duckType: string): { text: string; align: 'left' | 'right'; isNull: boolean }`

- [ ] **Step 1: Write failing tests** (locale fixed to `en-US` via an optional third param `locale = navigator.language`):

```ts
expect(formatCell(null, 'INTEGER')).toEqual({ text: 'NULL', align: 'left', isNull: true });
expect(formatCell(1234567, 'INTEGER', 'en-US').text).toBe('1,234,567');
expect(formatCell(1234567, 'INTEGER', 'en-US').align).toBe('right');
expect(formatCell(9007199254740993n, 'BIGINT', 'en-US').text).toBe('9,007,199,254,740,993');
expect(formatCell(1.5, 'DOUBLE', 'en-US').text).toBe('1.5');
expect(formatCell('12.30', 'DECIMAL(10,2)', 'en-US').text).toBe('12.30');   // keep scale
expect(formatCell(Date.UTC(2024, 0, 2), 'DATE').text).toBe('2024-01-02');
expect(formatCell(Date.UTC(2024, 0, 2, 3, 4, 5), 'TIMESTAMP').text).toBe('2024-01-02T03:04:05.000Z');
expect(formatCell([1n, 2n], 'BIGINT[]').text).toBe('[1,2]');
expect(formatCell({ a: 1n, b: null }, 'STRUCT(a BIGINT, b INTEGER)').text).toBe('{"a":1,"b":null}');
expect(formatCell(new Uint8Array([0xde, 0xad]), 'BLOB').text).toBe('\\xDE\\xAD');
expect(formatCell(true, 'BOOLEAN').text).toBe('true');
```

  Nested Arrow values (`Vector`, `StructRow`) are converted with `.toJSON()` / `toArray()` before stringifying; `bigint` serialized via a `JSON.stringify` replacer. *(Review Focus 4)*
- [ ] **Step 2:** Run `npx vitest run format` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5: Commit** `feat: cell formatting for DuckDB types`.

---

### Task 7: Virtualized results grid

**Files:** Create `src/ui/grid.ts`, grid styles in `src/styles.css`; Test `tests/e2e/grid.spec.ts`

**Interfaces:**
- Consumes: `formatCell`, `ColumnInfo`.
- Produces: `class ResultGrid { constructor(parent: HTMLElement); setResult(columns: ColumnInfo[], rows: unknown[][]): void; appendRows(rows: unknown[][]): void; clear(): void }`. DOM contract for tests: `.grid-header .col` per column showing `name` and `type`; `.grid-row` per rendered row; `.cell.null` for NULL.

- [ ] **Step 1: Write failing e2e test** (dev-only route `/?grid-demo` mounts a grid with 200,000 generated rows × 5 columns):
  - fewer than 200 `.grid-row` elements in the DOM;
  - scrolling the body to the bottom shows the text of row 199999 within 500 ms;
  - header shows `amount` and `DOUBLE`;
  - long string cell has `title` equal to the full value; double-click copies it (`navigator.clipboard.readText()` with clipboard permission granted).
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement: fixed row height (24 px), spacer element sized `rows × 24`, render visible window + 20-row buffer on `scroll` via `requestAnimationFrame`; columns via CSS grid with per-column widths; drag handle on header edge resizes width; horizontal scroll shared between header and body.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5: Commit** `feat: virtualized results grid`.

---

### Task 8: SQL editor

**Files:** Create `src/ui/editor.ts`; Test `tests/e2e/editor.spec.ts`

**Interfaces:**
- Produces: `createEditor(parent: HTMLElement, opts: { onRun(sql: string): void }): EditorApi` where `EditorApi = { getText(): string; setText(s: string): void; insertAtCursor(s: string): void; setSchema(tables: CatalogTable[]): void; focus(): void }`. Draft persisted to `localStorage['duckdb-viewer:draft']`, debounced 500 ms.

- [ ] **Step 1: Write failing e2e tests:**
  - type `SELECT 1`, press `Meta+Enter` (and `Control+Enter`) → `onRun` receives `SELECT 1`.
  - type `SELECT 1;\nSELECT 2`, select line 2, `Meta+Enter` → `onRun` receives `SELECT 2`.
  - after `setSchema([{name:'sales', columns:[{name:'region'}…]}])`, typing `SELECT reg` shows a completion option `region`; typing `FROM sa` shows `sales`.
  - type text, reload page → text restored.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement with `EditorView`, `sql({ dialect: DuckDBDialect, schema, upperCaseKeywords: true })` where `DuckDBDialect = SQLDialect.define({...StandardSQL.spec, keywords: StandardSQL.spec.keywords + ' <duckdb extras>' })` (extras: `pivot unpivot qualify summarize describe exclude replace columns read_csv_auto read_parquet read_json_auto range unnest list struct`); `setSchema` reconfigures through a `Compartment`; keymap `Mod-Enter`.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5: Commit** `feat: CodeMirror SQL editor with schema autocomplete`.

---

### Task 9: App shell — sidebar, history, run flow, drop zone

**Files:** Create `src/ui/sidebar.ts`, `src/ui/toolbar.ts`, `src/ui/toast.ts`, `src/history/store.ts`; Modify `src/main.ts`, `index.html`, `src/styles.css`; Tests `tests/unit/history.test.ts`, `tests/e2e/app.spec.ts`

**Interfaces:**
- Consumes: `Engine` (Tasks 4–5), `ResultGrid`, `createEditor`, `isReadOnly`.
- Produces:
  - `class HistoryStore { static open(dbName = 'duckdb-viewer'): Promise<HistoryStore>; add(e: { sql: string; at: number; rows: number | null; ms: number }): Promise<void>; list(): Promise<HistoryEntry[]> /* newest first */ }` — cap 500, skip if `sql` equals newest entry's.
  - `renderSidebar(el, { tables: CatalogTable[]; history: HistoryEntry[]; onInsert(name: string); onRemove(viewName: string); onPickHistory(sql: string) })`
  - Toolbar exposes `setState('idle' | 'running' | 'force-available')`, `setStatus(text)`, `showError(msg | null)`, `setExportEnabled(enabled: boolean, reason?: string)`; button ids `#run`, `#cancel`, `#export-csv`, `#export-parquet`, `#load-more`.
  - App state module-level in `main.ts`: `lastRun: { statement: string; readOnly: boolean } | null`.

- [ ] **Step 1: Write failing unit tests** (`fake-indexeddb/auto`): add 501 entries → `list()` length 500, newest first, oldest evicted; adding the same `sql` twice in a row stores one; same `sql` with another in between stores both.
- [ ] **Step 2: Write failing e2e tests** in `app.spec.ts`:
  - drop `sales.csv` onto `body` (Playwright `DataTransfer` dispatch) → sidebar shows `sales` with file icon; expand shows `amount DOUBLE`; click `region` inserts `region` into editor.
  - run `SELECT region, sum(amount) FROM sales GROUP BY 1 ORDER BY 1` → grid has 2 rows; status matches `/2 rows · first \d+ ms · total \d+ ms/`; History shows the query.
  - run `SELECT * FROM range(250000)` → status shows `100,000+ rows`; `#load-more` visible; click twice → status `250,000 rows`, `#load-more` hidden.
  - run `SELEC 1` → red error panel contains `syntax error`; grid empty; run `SELECT 1` → error gone.
  - run `CREATE TABLE z AS SELECT 1` → status `OK · 0 rows`; sidebar lists `z` (no file icon); export buttons disabled with tooltip. *(Review Focus 2)*
  - drop `notes.xlsx` → toast `Unsupported file type: .xlsx`; drop `My Sales (2024).csv` → sidebar shows `my_sales_2024`. *(Review Focus 1)*
  - click × on `sales` → gone from sidebar.
  - click a History item → editor text replaced with that query.
- [ ] **Step 3:** Run `npx vitest run history` and `npm run e2e -- app` → FAIL.
- [ ] **Step 4:** Implement. Layout per spec sketch (CSS grid: sidebar 260 px; editor 40% / results 60%). Run flow: `toolbar.setState('running')` → `engine.run` → `grid.setResult(columns, firstPage)` → status → history add → `sidebar` refresh via `engine.catalog()` → `editor.setSchema`. Row count text: `N rows` with `toLocaleString`, `100,000+` style while not done; timing shows `first <a> ms · total <b> ms`. Theme: CSS variables with dark defaults and a `@media (prefers-color-scheme: light)` override. Whole window is the drop zone with a visible overlay while dragging; a "+ open file" button triggers the hidden file input.
- [ ] **Step 5:** Run both → PASS.
- [ ] **Step 6: Commit** `feat: app shell with sidebar, history and run flow`.

---

### Task 10: Cancel and force stop

**Files:** Modify `src/db/engine.ts`, `src/ui/toolbar.ts`, `src/main.ts`; Test `tests/e2e/cancel.spec.ts`

**Interfaces:**
- Produces on `Engine`: `cancel(): Promise<void>` (soft: `cancelSent()` if the last statement is executing, and marks the current `RunHandle` cancelled so its next `fetch` rejects with `QueryCancelledError`); `forceRestart(): Promise<void>` (terminate worker, new `AsyncDuckDB` + connection, re-add every `FileEntry` under the **same** view names, `busy = false`). Any in-flight `run`/`fetch` promise rejects with `QueryCancelledError`.

- [ ] **Step 1: Write failing e2e tests:**
  - run a long query (`SELECT count(*) FROM range(10_000_000_000) a`) → `#cancel` enabled; click → within 3 s status `Cancelled`, `#run` enabled again; `SELECT 1` then works.
  - stub `engine.cancel` to a no-op via `__engine` → click cancel → after 3 s the button label becomes `Force stop`; click → notice text contains `Tables created with SQL were lost`; previously dropped `sales.csv` still queryable as `sales`; a prior `CREATE TABLE t` is gone from the sidebar.
  - Branch (api-findings #4): if `cancelSent` is absent, the first test is replaced by: clicking Cancel shows `Force stop` immediately.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. Toolbar starts a 3000 ms timer on Cancel; if the run promise hasn't settled, `setState('force-available')`.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5: Commit** `feat: soft cancel with force-stop escalation`.

---

### Task 11: Export

**Files:** Create `src/export/csv.ts`, `src/export/exporter.ts`; Modify `src/main.ts`, `src/ui/toolbar.ts`; Tests `tests/unit/csv.test.ts`, `tests/e2e/export.spec.ts`

**Interfaces:**
- Produces:
  - `batchToCsv(columns: ColumnInfo[], rows: unknown[][], withHeader: boolean): string` — RFC 4180: comma delimiter, `\n` line ends, quote fields containing `,` `"` `\n` `\r`, double inner quotes, NULL → empty field, bigint/nested via `formatCell` rules without locale grouping.
  - `exportResult(engine: Engine, stmt: string, format: 'csv' | 'parquet', onProgress: (rowsWritten: number) => void, signal: AbortSignal): Promise<void>`
  - Strategy selection: `'showSaveFilePicker' in window` → disk path; else in-memory path.
  - Disk path branch (api-findings #3): **if** BROWSER_FSACCESS writes work → `registerFileHandle('export.<ext>', handle, BROWSER_FSACCESS, true)` + `COPY (<stmt>) TO 'export.<ext>' (FORMAT <fmt>)`; **else** CSV streams `send(stmt, true)` pages of 100,000 through `batchToCsv` into `handle.createWritable()`; Parquet uses the in-memory path with toast `Large Parquet exports may run out of memory`.
  - In-memory path: `COPY` to virtual `result.<ext>`, `copyFileToBuffer`, download via object URL named `result.<ext>`, `dropFile`. On OOM / error → toast `Export failed: <msg>. For large exports use Chrome.`

- [ ] **Step 1: Write failing unit tests:**

```ts
const cols = [{ name: 'a', type: 'VARCHAR' }, { name: 'b', type: 'BIGINT' }];
expect(batchToCsv(cols, [['x,y', 1n], ['he said "hi"', null], ['l1\nl2', 3n]], true))
  .toBe('a,b\n"x,y",1\n"he said ""hi""",\n"l1\nl2",3\n');
expect(batchToCsv(cols, [], true)).toBe('a,b\n');
expect(batchToCsv(cols, [['p', 2n]], false)).toBe('p,2\n');
```

- [ ] **Step 2: Write failing e2e tests** (Chromium; stub `window.showSaveFilePicker` to return an OPFS file handle so the test can read back the bytes):
  - after `SELECT * FROM sales ORDER BY id`, `#export-csv` → written file has header `id,region,amount` and 5 data lines.
  - `#export-parquet` → written bytes start with `PAR1`; re-dropping the result as `result.parquet` and `SELECT count(*)` → 5.
  - export of `SELECT * FROM range(250000)` writes 250,000 data lines (full result, not the loaded 100k) and progress text reaches `250,000 rows written`.
  - Firefox project: `#export-csv` triggers a download event named `result.csv` with 6 lines.
  - export runs only the **last** statement: after `CREATE TABLE e AS SELECT 1 x; SELECT * FROM e`, exporting does not error with "already exists".
- [ ] **Step 3:** Run → FAIL.
- [ ] **Step 4:** Implement; export button shows progress and turns into Cancel export (aborts `signal`; disk writable is `abort()`ed).
- [ ] **Step 5:** Run → PASS.
- [ ] **Step 6: Commit** `feat: CSV/Parquet export with streaming to disk on Chromium`.

---

### Task 12: Offline PWA and self-hosted extensions

**Files:** Create `scripts/copy-duckdb-assets.mjs`, `public/icons/*`; Modify `vite.config.ts`, `package.json` (`prebuild` runs the script), `src/db/engine.ts`; Test `tests/e2e/offline.spec.ts` (runs against `vite preview` of the production build)

**Interfaces:**
- Consumes: api-findings #1 (list of non-static extensions).
- Produces: production build that works with network off after one online load.

- [ ] **Step 1: Write failing e2e test:**
  - load `/` online, wait for `navigator.serviceWorker.ready`; `context.setOffline(true)`; reload → app renders; drop `events.ndjson` and `users.parquet` → queries return 3 rows each.
  - throughout the test, `page.on('request')` records zero requests whose host differs from the preview origin.
  - manifest link present; `GET /manifest.webmanifest` has `name: "DuckDB Viewer"`, `display: "standalone"`.
- [ ] **Step 2:** Run `npm run build && npm run e2e:prod -- offline` → FAIL.
- [ ] **Step 3:** Implement: copy each needed `<name>.duckdb_extension.wasm` for the pinned version and platform (`wasm_eh`/`wasm_mvp`) into `public/duckdb-ext/v<ver>/<platform>/`; in `Engine.create()` run `SET custom_extension_repository='<origin>/duckdb-ext'` and `SET autoinstall_extension_repository` accordingly before first query; `vite-plugin-pwa` with `registerType: 'autoUpdate'`, `globPatterns` including `**/*.{js,css,html,wasm,svg,png}` and `maximumFileSizeToCacheInBytes` raised to cover the DuckDB wasm (~40 MB).
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5: Commit** `feat: installable offline PWA with self-hosted DuckDB extensions`.

---

### Task 13: Final verification

- [ ] **Step 1:** `npx tsc --noEmit` → no errors.
- [ ] **Step 2:** `npm run test` and `npm run e2e` and `npm run build && npm run e2e:prod` → all pass.
- [ ] **Step 3:** Manual check with a real ≥1 GB CSV in Chrome: drop, `SELECT count(*)`, confirm browser tab memory stays well under file size (Chrome task manager), UI stays responsive during the query.
- [ ] **Step 4:** Update `README.md` (run, build, test commands; browser support notes for export). Commit `docs: readme`.
