import * as duckdb from '@duckdb/duckdb-wasm';
import type { RecordBatch } from 'apache-arrow';
import mvpWasm from '@duckdb/duckdb-wasm/dist/duckdb-mvp.wasm?url';
import mvpWorker from '@duckdb/duckdb-wasm/dist/duckdb-browser-mvp.worker.js?url';
import ehWasm from '@duckdb/duckdb-wasm/dist/duckdb-eh.wasm?url';
import ehWorker from '@duckdb/duckdb-wasm/dist/duckdb-browser-eh.worker.js?url';
import type { ColumnInfo, Page, RunHandle } from './types';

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

export class Engine {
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
    await conn.query('SET autoinstall_known_extensions = false');
    return new Engine(db, conn, worker);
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
