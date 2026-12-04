import { addFixture, dropFixture, expect, openApp, query, runSql, test } from './helpers';

async function stubPicker(page: any) {
  await page.evaluate(() => {
    (window as any).showSaveFilePicker = async (opts: { suggestedName: string }) => {
      const root = await navigator.storage.getDirectory();
      const handle = await root.getFileHandle(`${Date.now()}-${opts.suggestedName}`, { create: true });
      (window as any).__saved = handle;
      return handle;
    };
  });
}
const savedText = (page: any) => page.evaluate(async () => (await (window as any).__saved.getFile()).text());

test.describe('engine', () => {
  test.beforeEach(async ({ page }) => openApp(page));

  test('a new run while a page is still loading gets only its own rows', async ({ page }) => {
    const r = await page.evaluate(async () => {
      const e = (window as any).__engine;
      const a = await e.run('SELECT * FROM range(2000000)');
      await a.fetch(100000);
      const pending = a.fetch(1000000).then(() => 'ok', (err: Error) => err.name);
      const b = await e.run('SELECT 42 AS x');
      const page = await b.fetch(10);
      return { rows: page.rows, done: page.done, pending: await pending };
    });
    expect(r.rows).toEqual([[42]]);
    expect(r.done).toBe(true);
    expect(['ok', 'QueryCancelledError']).toContain(r.pending);
  });

  test('queries and catalog calls made during a force restart wait for the new engine', async ({ page }) => {
    await addFixture(page, 'sales.csv');
    const r = await page.evaluate(async () => {
      const e = (window as any).__engine;
      const restart = e.forceRestart();
      const h = await e.run('SELECT count(*)::INT FROM sales');
      const rows = (await h.fetch(10)).rows;
      const names = (await e.catalog()).map((t: any) => t.name);
      await restart;
      return { rows, names };
    });
    expect(r.rows).toEqual([[5]]);
    expect(r.names).toContain('sales');
  });

  test('force restart stops an export stream instead of leaving it hanging', async ({ page }) => {
    const r = await page.evaluate(async () => {
      const e = (window as any).__engine;
      const h = await e.streamExport('SELECT * FROM range(5000000)');
      await h.fetch(100000);
      await e.forceRestart();
      return h.fetch(100000).then(() => 'ok', (err: Error) => err.name);
    });
    expect(r).toBe('QueryCancelledError');
  });
});

test.describe('app', () => {
  test.beforeEach(async ({ page }) => {
    await openApp(page);
    await stubPicker(page);
  });

  test('exporting a WITH … INSERT statement does not insert again', async ({ page }) => {
    await runSql(page, 'CREATE TABLE t(x INT); WITH x AS (SELECT 1) INSERT INTO t SELECT * FROM x');
    if (await page.locator('#export-csv').isEnabled()) {
      await page.locator('#export-csv').click();
      await expect(page.locator('#export-cancel')).toBeHidden();
    }
    expect(await query(page, 'SELECT count(*)::INT FROM t')).toEqual([[1]]);
  });

  test('export sees temp tables created in the same script', async ({ page }) => {
    await runSql(page, 'CREATE TEMP TABLE tt AS SELECT 7 AS v; SELECT * FROM tt');
    await page.locator('#export-csv').click();
    await expect(page.locator('#export-status')).toHaveText('1 row written');
    expect(await savedText(page)).toBe('v\n7\n');
  });

  test('export sees session variables', async ({ page }) => {
    await runSql(page, "SET VARIABLE myv = 5; SELECT getvariable('myv') AS g");
    await page.locator('#export-csv').click();
    await expect(page.locator('#export-status')).toHaveText('1 row written');
    expect(await savedText(page)).toBe('g\n5\n');
  });

  test('infinite dates and timestamps render', async ({ page }) => {
    await runSql(page, "SELECT 'infinity'::DATE d, 'infinity'::TIMESTAMP t, '-infinity'::TIMESTAMP n, DATE '2024-01-02' ok");
    await expect(page.locator('#error')).toBeHidden();
    await expect(page.locator('.grid-row .cell')).toHaveText(['infinity', 'infinity', '-infinity', '2024-01-02']);
  });
});

test.describe('history storage failures', () => {
  test('a failing history write keeps the result on screen', async ({ page }) => {
    await page.addInitScript(() => {
      IDBObjectStore.prototype.add = function () {
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      };
    });
    await openApp(page);
    await runSql(page, 'SELECT 1 AS one');
    await expect(page.locator('#error')).toBeHidden();
    await expect(page.locator('.grid-row')).toHaveText('1');
    await expect(page.locator('#status')).toHaveText(/^1 row/);
  });

  test('the app starts and runs queries when IndexedDB is unavailable', async ({ page }) => {
    await page.addInitScript(() => {
      IDBFactory.prototype.open = function () {
        throw new DOMException('blocked', 'SecurityError');
      };
    });
    await openApp(page);
    await dropFixture(page, 'sales.csv');
    await runSql(page, 'SELECT count(*)::INT FROM sales');
    await expect(page.locator('.grid-row')).toHaveText('5');
  });
});
