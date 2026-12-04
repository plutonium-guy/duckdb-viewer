import { addFixture, expect, openApp, query, test } from './helpers';

test.beforeEach(async ({ page }) => openApp(page));

const run = (page: any, sql: string, sizes: number[]) =>
  page.evaluate(
    async ({ sql, sizes }: { sql: string; sizes: number[] }) => {
      const h = await (window as any).__engine.run(sql);
      const pages = [];
      for (const n of sizes) {
        const p = await h.fetch(n);
        pages.push({ count: p.rows.length, done: p.done, first: p.rows[0] === undefined ? null : String(p.rows[0]) });
      }
      return { columns: h.columns, pages };
    },
    { sql, sizes },
  );

test('duplicate column names stay positional', async ({ page }) => {
  const r = await page.evaluate(async () => {
    const h = await (window as any).__engine.run('SELECT 1 AS a, 2 AS a');
    return { columns: h.columns, rows: (await h.fetch(10)).rows };
  });
  expect(r.columns.map((c: any) => c.name)).toEqual(['a', 'a']);
  expect(r.rows).toEqual([[1, 2]]);
});

test('script runs earlier statements and pages the last one', async ({ page }) => {
  const r = await run(page, 'CREATE TABLE t AS SELECT range AS i FROM range(250000); SELECT i FROM t ORDER BY i', [100000, 100000, 100000, 100000]);
  expect(r.pages).toEqual([
    { count: 100000, done: false, first: '0' },
    { count: 100000, done: false, first: '100000' },
    { count: 50000, done: true, first: '200000' },
    { count: 0, done: true, first: null },
  ]);
});

test('CREATE TABLE AS shows DuckDB\'s Count result', async ({ page }) => {
  const r = await run(page, 'CREATE TABLE u AS SELECT 1', [10]);
  expect(r.columns).toEqual([{ name: 'Count', type: 'BIGINT' }]);
  expect(r.pages).toEqual([{ count: 1, done: true, first: '1' }]);
});

test('comment-only script has no columns and an empty done page', async ({ page }) => {
  const r = await run(page, '-- nothing to run\n;', [10]);
  expect(r.columns).toEqual([]);
  expect(r.pages).toEqual([{ count: 0, done: true, first: null }]);
});

test('lastStatement is the final statement of the script', async ({ page }) => {
  const last = await page.evaluate(async () => (await (window as any).__engine.run("SELECT 1;\n SELECT ';' AS x; -- end")).lastStatement);
  expect(last).toBe("SELECT ';' AS x");
});

test('column types are DuckDB type names', async ({ page }) => {
  const r = await run(page, "SELECT 1::INTEGER a, 2::BIGINT b, 1.5::DOUBLE c, 'x' d, DATE '2024-01-02' e, 1.25::DECIMAL(10,2) f, [1,2] g, true h", [1]);
  expect(r.columns.map((c: any) => c.type)).toEqual(['INTEGER', 'BIGINT', 'DOUBLE', 'VARCHAR', 'DATE', 'DECIMAL(10,2)', 'INTEGER[]', 'BOOLEAN']);
});

test('syntax error rejects and the engine stays usable', async ({ page }) => {
  await expect(query(page, 'SELEC 1')).rejects.toThrow(/syntax error/i);
  expect(await query(page, 'SELECT 1')).toEqual([[1]]);
});

test('unreadable file rejects and the engine stays usable', async ({ page }) => {
  const failed = await addFixture(page, 'broken.parquet')
    .then((view) => query(page, `SELECT * FROM ${view}`))
    .then(() => false, () => true);
  expect(failed).toBe(true);
  expect(await query(page, 'SELECT 1')).toEqual([[1]]);
});

test('run while busy rejects', async ({ page }) => {
  const msg = await page.evaluate(async () => {
    const e = (window as any).__engine;
    const first = e.run('SELECT count(*) FROM range(300000000)');
    try {
      await e.run('SELECT 1');
      return 'no error';
    } catch (err) {
      return (err as Error).message;
    } finally {
      await first;
    }
  });
  expect(msg).toBe('busy');
});

test('catalog and file changes between fetches do not cut the stream short', async ({ page }) => {
  await addFixture(page, 'sales.csv');
  const counts = await page.evaluate(async () => {
    const e = (window as any).__engine;
    const h = await e.run('SELECT * FROM range(250000)');
    const out = [(await h.fetch(100000)).rows.length];
    await e.catalog();
    await e.removeFile('sales');
    out.push((await h.fetch(100000)).rows.length, (await h.fetch(100000)).rows.length);
    return out;
  });
  expect(counts).toEqual([100000, 100000, 50000]);
});
