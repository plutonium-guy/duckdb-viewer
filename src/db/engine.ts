import * as duckdb from '@duckdb/duckdb-wasm';
import type { RecordBatch } from 'apache-arrow';
import mvpWasm from '@duckdb/duckdb-wasm/dist/duckdb-mvp.wasm?url';
import mvpWorker from '@duckdb/duckdb-wasm/dist/duckdb-browser-mvp.worker.js?url';
import ehWasm from '@duckdb/duckdb-wasm/dist/duckdb-eh.wasm?url';
import ehWorker from '@duckdb/duckdb-wasm/dist/duckdb-browser-eh.worker.js?url';
import { extOf, readerSql, viewNameFor } from './naming';
import { UnsupportedFileError, type CatalogTable, type ColumnInfo, type FileEntry, type Page, type RunHandle } from './types';

const BUNDLES: duckdb.DuckDBBundles = {
  mvp: { mainModule: mvpWasm, mainWorker: mvpWorker },
  eh: { mainModule: ehWasm, mainWorker: ehWorker },
};

type BatchReader = AsyncIterator<RecordBatch>;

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
  ) {
    if (first) this.pending = batchRows(first);
    if (!reader) this.exhausted = true;
  }

  async fetch(maxRows: number): Promise<Page> {
    while (this.pending.length < maxRows && !this.exhausted) {
      const next = await this.reader!.next();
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

const quoteIdent = (name: string) => `"${name.replace(/"/g, '""')}"`;
const quoteLit = (s: string) => `'${s.replace(/'/g, "''")}'`;

export class Engine {
  private readonly registry = new Map<string, FileEntry>();

  private constructor(
    private db: duckdb.AsyncDuckDB,
    private conn: duckdb.AsyncDuckDBConnection,
    private worker: Worker,
  ) {}

  static async create(): Promise<Engine> {
    const bundle = await duckdb.selectBundle(BUNDLES);
    const worker = new Worker(bundle.mainWorker!);
    const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), worker);
    await db.instantiate(bundle.mainModule, bundle.pthreadWorker);
    const conn = await db.connect();
    await configure(conn);
    return new Engine(db, conn, worker);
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
    await this.conn.query(`DROP VIEW IF EXISTS ${quoteIdent(viewName)}`);
    if (entry) await this.db.dropFile(registeredName(entry));
    this.registry.delete(viewName);
  }

  async catalog(): Promise<CatalogTable[]> {
    const tables = await this.conn.query(
      `SELECT table_name AS name, table_type AS type FROM information_schema.tables WHERE table_schema = 'main' ORDER BY table_name`,
    );
    const columns = await this.conn.query(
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
      await this.conn.query(`CREATE VIEW ${quoteIdent(entry.viewName)} AS SELECT * FROM ${readerSql(entry.ext, name)}`);
    } catch (err) {
      await this.db.dropFile(name);
      throw err;
    }
  }

  async run(sql: string): Promise<RunHandle> {
    const started = performance.now();
    const reader = await this.conn.send(sql, true);
    const iter = reader[Symbol.asyncIterator]() as BatchReader;
    const first = await iter.next();
    const columns: ColumnInfo[] = reader.schema.fields.map((f) => ({ name: f.name, type: String(f.type) }));
    const firstResultMs = performance.now() - started;
    return new StreamedResult(columns, sql, firstResultMs, first.done ? null : iter, first.done ? null : first.value);
  }

  /** Exposed for later tasks (restart / dispose). */
  get internals() {
    return { db: this.db, conn: this.conn, worker: this.worker };
  }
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
