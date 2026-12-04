// Downloads the DuckDB extensions that duckdb-wasm does not link statically into
// public/duckdb-ext/<duckdb version>/<platform>/ so the app can serve them itself.
// Runs at build/dev time only; the app never contacts extensions.duckdb.org.
import { createDuckDB, NODE_RUNTIME, VoidLogger } from '@duckdb/duckdb-wasm/blocking';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const EXTENSIONS = ['json', 'parquet'];
const PLATFORMS = ['wasm_eh', 'wasm_mvp'];

const require = createRequire(import.meta.url);
const dist = path.dirname(require.resolve('@duckdb/duckdb-wasm'));
const db = await createDuckDB(
  { mvp: { mainModule: path.join(dist, 'duckdb-mvp.wasm'), mainWorker: '' }, eh: { mainModule: path.join(dist, 'duckdb-eh.wasm'), mainWorker: '' } },
  new VoidLogger(), NODE_RUNTIME,
);
await db.instantiate();
const version = db.connect().query('SELECT version() AS v').get(0).v;

const root = path.resolve('public/duckdb-ext', version);
fs.writeFileSync(path.resolve('src/db/duckdb-version.json'), JSON.stringify({ version }) + '\n');
for (const platform of PLATFORMS) {
  for (const ext of EXTENSIONS) {
    const dest = path.join(root, platform, `${ext}.duckdb_extension.wasm`);
    if (fs.existsSync(dest)) continue;
    const url = `https://extensions.duckdb.org/${version}/${platform}/${ext}.duckdb_extension.wasm`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
    console.log('downloaded', path.relative(process.cwd(), dest));
  }
}
