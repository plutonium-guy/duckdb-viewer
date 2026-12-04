import * as duckdb from '@duckdb/duckdb-wasm';
import { DataType, type RecordBatch, type Vector } from 'apache-arrow';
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
  /** The worker request currently outstanding for this stream (not raced). */
  private inflight: Promise<unknown> | null = null;

  constructor(
    readonly columns: ColumnInfo[],
    readonly lastStatement: string,
    readonly firstResultMs: number,
    private readonly reader: BatchReader | null,
    first: RecordBatch | null,
    readonly signal: StopSignal = new StopSignal(),
  ) {
    if (first) this.pending = batchRows(first);
    if (!reader) this.exhausted = true;
  }

  async fetch(maxRows: number): Promise<Page> {
    while (this.pending.length < maxRows && !this.exhausted) {
      const raw = this.reader!.next();
      this.inflight = raw;
      let next: IteratorResult<RecordBatch>;
      try {
        next = await this.signal.race(raw);
      } finally {
        if (this.inflight === raw) this.inflight = null;
      }
      if (next.done) this.exhausted = true;
      else this.pending.push(...batchRows(next.value));
    }
    const rows = this.pending.splice(0, maxRows);
    return { rows, done: this.exhausted && this.pending.length === 0 };
  }

  /** Stops reading and waits until the worker has answered any outstanding request. */
  async close(): Promise<void> {
    this.signal.stop();
    this.exhausted = true;
    await this.inflight?.catch(() => undefined);
  }
}

const INT64_MAX = 9223372036854775807n;

/**
 * Arrow's timestamp getter converts int64 to number and throws on DuckDB's ±infinity
 * (int64 max/min), so those are read raw and returned as the strings DuckDB prints.
 */
function getter(vector: Vector): (r: number) => unknown {
  if (!DataType.isTimestamp(vector.type)) return (r) => vector.get(r);
  const data = vector.data[0];
  const values = data.values as unknown as BigInt64Array;
  return (r) => {
    if (!vector.isValid(r)) return null;
    const raw = values[data.offset + r];
    if (raw >= INT64_MAX) return 'infinity';
    if (raw <= -INT64_MAX) return '-infinity';
    return vector.get(r);
  };
}

function batchRows(batch: RecordBatch): unknown[][] {
  const cols = batch.schema.fields.map((_, i) => getter(batch.getChildAt(i)!));
  const out: unknown[][] = new Array(batch.numRows);
  for (let r = 0; r < batch.numRows; r++) out[r] = cols.map((get) => get(r));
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
  /** The result stream currently open on `conn` (grid or export). */
  private active: StreamedResult | null = null;
  /** Resolves when the engine is usable; replaced while a force restart boots a new worker. */
  private ready: Promise<void> = Promise.resolve();

  /**
   * `conn` runs user queries and exports (so exports see the session's temp tables and
   * variables); `meta` runs catalog and view DDL. They must differ: any query on a
   * connection ends that connection's open result stream.
   */
  private constructor(
    private db: duckdb.AsyncDuckDB,
    private conn: duckdb.AsyncDuckDBConnection,
    private meta: duckdb.AsyncDuckDBConnection,
    private worker: Worker,
  ) {}

  static async create(): Promise<Engine> {
    const s = await boot();
    return new Engine(s.db, s.conn, s.meta, s.worker);
  }

  /**
   * Soft cancel: asks DuckDB to interrupt the running query and stops reading the
   * current result stream. Some operations don't stop promptly; see forceRestart.
   */
  async cancel(): Promise<void> {
    const signal = this.signal;
    await this.conn.cancelSent().catch(() => false);
    signal.stop();
    this.active?.signal.stop();
  }

  /**
   * Hard stop: kills the worker, boots a fresh DuckDB and re-opens every file under its
   * existing view name. Tables and views created with SQL are lost.
   */
  async forceRestart(): Promise<void> {
    this.signal.stop();
    this.active?.signal.stop();
    this.active = null;
    this.running = false;
    this.worker.terminate();
    this.ready = (async () => {
      const s = await boot();
      Object.assign(this, { db: s.db, conn: s.conn, meta: s.meta, worker: s.worker });
      for (const entry of this.registry.values()) {
        try {
          await this.registerView(entry);
        } catch {
          this.registry.delete(entry.viewName);
        }
      }
    })();
    await this.ready;
  }

  files(): readonly FileEntry[] {
    return [...this.registry.values()];
  }

  async addFile(file: File): Promise<FileEntry> {
    await this.ready;
    const ext = extOf(file.name);
    if (!ext) throw new UnsupportedFileError(`Unsupported file type: ${unsupportedExt(file.name)}`);
    const taken = new Set((await this.catalog()).map((t) => t.name));
    const entry: FileEntry = { file, ext, viewName: viewNameFor(file.name, taken) };
    await this.registerView(entry);
    this.registry.set(entry.viewName, entry);
    return entry;
  }

  async removeFile(viewName: string): Promise<void> {
    await this.ready;
    const entry = this.registry.get(viewName);
    await this.meta.query(`DROP VIEW IF EXISTS ${quoteIdent(viewName)}`);
    if (entry) await this.db.dropFile(registeredName(entry));
    this.registry.delete(viewName);
  }

  async catalog(): Promise<CatalogTable[]> {
    await this.ready;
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
   * Claims `conn` for a new statement: waits for any restart, closes the stream that is
   * open on it (draining its outstanding worker request so batches can't cross over).
   */
  private async claim(): Promise<StopSignal> {
    await this.ready;
    if (this.running) throw new Error('busy');
    this.running = true;
    const previous = this.active;
    this.active = null;
    await previous?.close();
    return (this.signal = new StopSignal());
  }

  private async openStream(sql: string, lastStatement: string, signal: StopSignal): Promise<StreamedResult> {
    const started = performance.now();
    const reader = await signal.race(this.conn.send(sql, true));
    const iter = reader[Symbol.asyncIterator]() as BatchReader;
    const first = await signal.race(iter.next());
    const columns: ColumnInfo[] = reader.schema.fields.map((f) => ({ name: f.name, type: duckTypeOf(f.type) }));
    const result = new StreamedResult(columns, lastStatement, performance.now() - started, first.done ? null : iter, first.done ? null : first.value, signal);
    this.active = result;
    return result;
  }

  /**
   * Runs a script. DuckDB-WASM's `send` executes every statement and streams the
   * last one's result, so the whole script goes in one call (and stays cancellable).
   */
  async run(sql: string): Promise<RunHandle> {
    const statements = splitStatements(sql);
    if (statements.length === 0) return new StreamedResult([], '', 0, null, null);
    const signal = await this.claim();
    try {
      return await this.openStream(statements.join(';\n'), statements[statements.length - 1], signal);
    } catch (err) {
      if (signal.stopped) throw new QueryCancelledError('Query cancelled');
      throw err;
    } finally {
      if (this.signal === signal) this.running = false;
    }
  }

  /**
   * Streams the result of one statement for export, on the query connection (so session
   * state is visible). This closes the grid's open stream. The statement is wrapped as a
   * subquery so anything that isn't a query (e.g. `WITH … INSERT`) fails instead of
   * running again.
   */
  async streamExport(stmt: string): Promise<RunHandle> {
    const signal = await this.claim();
    try {
      return await this.openStream(asSubquery(stmt), stmt, signal);
    } catch (err) {
      if (signal.stopped) throw new QueryCancelledError('Query cancelled');
      throw err;
    } finally {
      if (this.signal === signal) this.running = false;
    }
  }

  /** `COPY (stmt) TO` an in-memory file and returns its bytes. Whole file is held in memory. */
  async copyToBuffer(stmt: string, format: 'csv' | 'parquet'): Promise<{ bytes: Uint8Array; rows: number }> {
    const signal = await this.claim();
    const name = `export-${++exportCounter}.${format}`;
    const opts = format === 'csv' ? 'FORMAT CSV, HEADER' : 'FORMAT PARQUET';
    try {
      const res = await signal.race(this.conn.query(`COPY ${asSubquery(stmt)} TO ${quoteLit(name)} (${opts})`));
      const rows = Number(res.getChildAt(0)?.get(0) ?? 0);
      return { bytes: await signal.race(this.db.copyFileToBuffer(name)), rows };
    } catch (err) {
      if (signal.stopped) throw new QueryCancelledError('Query cancelled');
      throw err;
    } finally {
      if (this.signal === signal) this.running = false;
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
  for (const c of [conn, meta]) await configure(c);
  return { db, conn, meta, worker };
}

/**
 * `(SELECT * FROM (stmt))`. Newlines keep a trailing `-- comment` in stmt from
 * swallowing the closing parentheses.
 */
function asSubquery(stmt: string): string {
  return `(SELECT * FROM (\n${stmt}\n))`;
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
