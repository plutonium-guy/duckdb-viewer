import * as duckdb from '@duckdb/duckdb-wasm';
import type { RecordBatch } from 'apache-arrow';
import mvpWasm from '@duckdb/duckdb-wasm/dist/duckdb-mvp.wasm?url';
import mvpWorker from '@duckdb/duckdb-wasm/dist/duckdb-browser-mvp.worker.js?url';
import ehWasm from '@duckdb/duckdb-wasm/dist/duckdb-eh.wasm?url';
import ehWorker from '@duckdb/duckdb-wasm/dist/duckdb-browser-eh.worker.js?url';
import { duckTypeOf } from './arrow-types';
import { extOf, readerSql, viewNameFor } from './naming';
import { splitStatements } from './statements';
import { QueryCancelledError, UnsupportedFileError, type CatalogTable, type ColumnInfo, type FileEntry, type Page, type RunHandle } from './types';

const BUNDLES: duckdb.DuckDBBundles = {
  mvp: { mainModule: mvpWasm, mainWorker: mvpWorker },
  eh: { mainModule: ehWasm, mainWorker: ehWorker },
};

type BatchReader = AsyncIterator<RecordBatch>;

/** Settles every promise raced against it when the engine is cancelled or restarted. */
class StopSignal {
  readonly promise: Promise<never>;
  private rejectFn!: (e: Error) => void;
  stopped = false;

  constructor() {
    this.promise = new Promise<never>((_, reject) => (this.rejectFn = reject));
    this.promise.catch(() => undefined);
  }

  stop(): void {
    this.stopped = true;
    this.rejectFn(new QueryCancelledError('Query cancelled'));
  }

  race<T>(p: Promise<T>): Promise<T> {
    if (this.stopped) return Promise.reject(new QueryCancelledError('Query cancelled'));
    return Promise.race([p, this.promise]);
  }
}

/** Pulls positional rows out of a stream of Arrow record batches, `maxRows` at a time. */
class StreamedResult implements RunHandle {
  private pending: unknown[][] = [];
  private exhausted = false;

  constructor(
    readonly columns: ColumnInfo[],
    readonly lastStatement: string,
    readonly firstResultMs: number,
    private readonly reader: BatchReader | null,
    first: RecordBatch | null,
    private readonly signal: StopSignal = new StopSignal(),
  ) {
    if (first) this.pending = batchRows(first);
    if (!reader) this.exhausted = true;
  }

  async fetch(maxRows: number): Promise<Page> {
    while (this.pending.length < maxRows && !this.exhausted) {
      const next = await this.signal.race(this.reader!.next());
      if (next.done) this.exhausted = true;
      else this.pending.push(...batchRows(next.value));
    }
    const rows = this.pending.splice(0, maxRows);
    return { rows, done: this.exhausted && this.pending.length === 0 };
  }
}

function batchRows(batch: RecordBatch): unknown[][] {
  const cols = batch.schema.fields.map((_, i) => batch.getChildAt(i)!);
  const out: unknown[][] = new Array(batch.numRows);
  for (let r = 0; r < batch.numRows; r++) out[r] = cols.map((c) => c.get(r));
  return out;
}

let exportCounter = 0;
const quoteIdent = (name: string) => `"${name.replace(/"/g, '""')}"`;
const quoteLit = (s: string) => `'${s.replace(/'/g, "''")}'`;

export class Engine {
  private readonly registry = new Map<string, FileEntry>();
  private running = false;
  /** Signal for the current run; replaced on every run, stopped by cancel/forceRestart. */
  private signal = new StopSignal();

  /**
   * `conn` runs user queries; `meta` runs catalog and view DDL. They must differ:
   * any query on a connection ends that connection's open result stream.
   */
  private constructor(
    private db: duckdb.AsyncDuckDB,
    private conn: duckdb.AsyncDuckDBConnection,
    private meta: duckdb.AsyncDuckDBConnection,
    private exp: duckdb.AsyncDuckDBConnection,
    private worker: Worker,
  ) {}

  static async create(): Promise<Engine> {
    const s = await boot();
    return new Engine(s.db, s.conn, s.meta, s.exp, s.worker);
  }

  /**
   * Soft cancel: asks DuckDB to interrupt the running query and stops reading the
   * current result stream. Some operations don't stop promptly; see forceRestart.
   */
  async cancel(): Promise<void> {
    const signal = this.signal;
    await this.conn.cancelSent().catch(() => false);
    signal.stop();
  }

  /**
   * Hard stop: kills the worker, boots a fresh DuckDB and re-opens every file under its
   * existing view name. Tables and views created with SQL are lost.
   */
  async forceRestart(): Promise<void> {
    this.signal.stop();
    this.worker.terminate();
    const s = await boot();
    Object.assign(this, { db: s.db, conn: s.conn, meta: s.meta, exp: s.exp, worker: s.worker });
    this.running = false;
    for (const entry of this.registry.values()) {
      try {
        await this.registerView(entry);
      } catch {
        this.registry.delete(entry.viewName);
      }
    }
  }

  files(): readonly FileEntry[] {
    return [...this.registry.values()];
  }

  async addFile(file: File): Promise<FileEntry> {
    const ext = extOf(file.name);
    if (!ext) throw new UnsupportedFileError(`Unsupported file type: ${unsupportedExt(file.name)}`);
    const taken = new Set((await this.catalog()).map((t) => t.name));
    const entry: FileEntry = { file, ext, viewName: viewNameFor(file.name, taken) };
    await this.registerView(entry);
    this.registry.set(entry.viewName, entry);
    return entry;
  }

  async removeFile(viewName: string): Promise<void> {
    const entry = this.registry.get(viewName);
    await this.meta.query(`DROP VIEW IF EXISTS ${quoteIdent(viewName)}`);
    if (entry) await this.db.dropFile(registeredName(entry));
    this.registry.delete(viewName);
  }

  async catalog(): Promise<CatalogTable[]> {
    const tables = await this.meta.query(
      `SELECT table_name AS name, table_type AS type FROM information_schema.tables WHERE table_schema = 'main' ORDER BY table_name`,
    );
    const columns = await this.meta.query(
      `SELECT table_name AS t, column_name AS name, data_type AS type FROM information_schema.columns WHERE table_schema = 'main' ORDER BY table_name, ordinal_position`,
    );
    const byTable = new Map<string, ColumnInfo[]>();
    for (const row of columns.toArray()) {
      const list = byTable.get(row.t) ?? [];
      list.push({ name: row.name, type: row.type });
      byTable.set(row.t, list);
    }
    return tables.toArray().map((row) => ({
      name: row.name as string,
      kind: row.type === 'VIEW' ? 'view' : 'table',
      fromFile: this.registry.has(row.name),
      columns: byTable.get(row.name) ?? [],
    }));
  }

  private async registerView(entry: FileEntry): Promise<void> {
    const name = registeredName(entry);
    await this.db.registerFileHandle(name, entry.file, duckdb.DuckDBDataProtocol.BROWSER_FILEREADER, true);
    try {
      await this.meta.query(`CREATE VIEW ${quoteIdent(entry.viewName)} AS SELECT * FROM ${readerSql(entry.ext, name)}`);
    } catch (err) {
      await this.db.dropFile(name);
      throw err;
    }
  }

  get busy(): boolean {
    return this.running;
  }

  /**
   * Runs a script. DuckDB-WASM's `send` executes every statement and streams the
   * last one's result, so the whole script goes in one call (and stays cancellable).
   */
  async run(sql: string): Promise<RunHandle> {
    if (this.running) throw new Error('busy');
    const statements = splitStatements(sql);
    if (statements.length === 0) return new StreamedResult([], '', 0, null, null);
    this.running = true;
    const signal = (this.signal = new StopSignal());
    try {
      const started = performance.now();
      const reader = await signal.race(this.conn.send(statements.join(';\n'), true));
      const iter = reader[Symbol.asyncIterator]() as BatchReader;
      const first = await signal.race(iter.next());
      const columns: ColumnInfo[] = reader.schema.fields.map((f) => ({ name: f.name, type: duckTypeOf(f.type) }));
      const lastStatement = statements[statements.length - 1];
      return new StreamedResult(columns, lastStatement, performance.now() - started, first.done ? null : iter, first.done ? null : first.value, signal);
    } catch (err) {
      if (signal.stopped) throw new QueryCancelledError('Query cancelled');
      throw err;
    } finally {
      if (this.signal === signal) this.running = false;
    }
  }

  /**
   * Streams one read-only statement on the export connection, so the grid's open
   * result stream on the query connection is left alone.
   */
  async streamExport(stmt: string): Promise<RunHandle> {
    const reader = await this.exp.send(stmt, true);
    const iter = reader[Symbol.asyncIterator]() as BatchReader;
    const first = await iter.next();
    const columns: ColumnInfo[] = reader.schema.fields.map((f) => ({ name: f.name, type: duckTypeOf(f.type) }));
    return new StreamedResult(columns, stmt, 0, first.done ? null : iter, first.done ? null : first.value);
  }

  /** `COPY (stmt) TO` an in-memory file and returns its bytes. Whole file is held in memory. */
  async copyToBuffer(stmt: string, format: 'csv' | 'parquet'): Promise<{ bytes: Uint8Array; rows: number }> {
    const name = `export-${++exportCounter}.${format}`;
    const opts = format === 'csv' ? 'FORMAT CSV, HEADER' : 'FORMAT PARQUET';
    try {
      // Newlines keep a trailing `-- comment` in stmt from swallowing the closing parenthesis.
      const res = await this.exp.query(`COPY (\n${stmt}\n) TO ${quoteLit(name)} (${opts})`);
      const rows = Number(res.getChildAt(0)?.get(0) ?? 0);
      return { bytes: await this.db.copyFileToBuffer(name), rows };
    } finally {
      await this.db.dropFile(name).catch(() => undefined);
    }
  }

  /** Exposed for later tasks (restart / dispose). */
  get internals() {
    return { db: this.db, conn: this.conn, worker: this.worker };
  }
}

async function boot() {
  const bundle = await duckdb.selectBundle(BUNDLES);
  const worker = new Worker(bundle.mainWorker!);
  const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), worker);
  await db.instantiate(bundle.mainModule, bundle.pthreadWorker);
  const conn = await db.connect();
  const meta = await db.connect();
  const exp = await db.connect();
  for (const c of [conn, meta, exp]) await configure(c);
  return { db, conn, meta, exp, worker };
}

/** Registered under the view name so two files with the same name don't clash. */
function registeredName(entry: FileEntry): string {
  return `${entry.viewName}.${entry.ext}`;
}

function unsupportedExt(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return dot < 0 ? '(none)' : fileName.slice(dot).toLowerCase();
}

/** Extensions are served from this app's origin; never from extensions.duckdb.org. */
async function configure(conn: duckdb.AsyncDuckDBConnection): Promise<void> {
  const repo = new URL(`${import.meta.env.BASE_URL}duckdb-ext`, location.href).href.replace(/\/$/, '');
  await conn.query('SET autoinstall_known_extensions = false');
  await conn.query(`SET custom_extension_repository = ${quoteLit(repo)}`);
}
