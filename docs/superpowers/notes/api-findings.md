# DuckDB-WASM API findings (Task 1 spike)

Pinned: `@duckdb/duckdb-wasm` 1.33.1-dev57.0 → DuckDB v1.5.4. `apache-arrow` 17.0.0 (declared as a regular dependency of duckdb-wasm, not a peer; installed explicitly at the same version so there is a single copy). Chromium selects the `wasm_eh` bundle.

1. **Extensions.** `json` and `parquet` are **not** statically linked (`duckdb_extensions()` → loaded=false, installed=false). On first use DuckDB fetches
   `https://extensions.duckdb.org/v1.5.4/<platform>/<name>.duckdb_extension.wasm` even with `autoinstall_known_extensions=false`.
   With the network blocked the load fails with `RuntimeError: table index is out of bounds` and the instance is left unusable.
   → Must self-host `json` and `parquet` for `wasm_eh` and `wasm_mvp` (≈0.8 MB + ≈3.2 MB each) and point `custom_extension_repository` at the app origin. `icu` was not needed (`TIMESTAMPTZ` literal worked without it).
2. **Statement extraction.** `AsyncDuckDBConnection` has no `extractStatements` (only `query`, `send`, `prepare`, `getTableNames`, `cancelSent`).
   → Use the TypeScript `splitStatements` (Task 3) as the implementation.
3. **COPY to a `BROWSER_FSACCESS` handle.** `registerFileHandle(name, FileSystemFileHandle, BROWSER_FSACCESS, true)` + `COPY ... TO name` reports success (5 rows) but the file stays **empty**.
   → Not usable. Chromium export uses the fallback: CSV streams Arrow pages through `batchToCsv` into `createWritable()`; Parquet uses in-memory `COPY` + `copyFileToBuffer` written to the picked handle, with the large-export warning.
4. **Cancel.** `conn.cancelSent(): Promise<boolean>` exists (returns `true` when idle).
5. **Column types.** Arrow schema types (`Float64`, `Utf8`, ...) are what `send` exposes, not DuckDB type names.
