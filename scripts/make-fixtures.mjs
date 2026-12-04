// Generates test fixtures using the node build of duckdb-wasm.
import { createDuckDB, ConsoleLogger, NODE_RUNTIME, VoidLogger } from '@duckdb/duckdb-wasm/blocking';
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const dist = path.dirname(require.resolve('@duckdb/duckdb-wasm'));
const out = path.resolve('tests/fixtures');
fs.mkdirSync(out, { recursive: true });

const db = await createDuckDB(
  { mvp: { mainModule: path.join(dist, 'duckdb-mvp.wasm'), mainWorker: '' }, eh: { mainModule: path.join(dist, 'duckdb-eh.wasm'), mainWorker: '' } },
  new VoidLogger(), NODE_RUNTIME,
);
await db.instantiate();
const conn = db.connect();
const target = path.join(out, 'users.parquet');
conn.query(`COPY (SELECT * FROM (VALUES (1, 'ann', 9007199254740993::BIGINT, [1,2]), (2, 'bob', 2::BIGINT, [3]), (3, 'cy', NULL::BIGINT, []::INT[])) t(id, name, big, tags)) TO '${target}' (FORMAT PARQUET)`);
console.log('wrote', target, fs.statSync(target).size);
void ConsoleLogger;
