import { addFixture, dropFixture, expect, openApp, runSql, test } from './helpers';

/** Replaces the save picker with one that writes into OPFS so the test can read the bytes back. */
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
const savedBytes = (page: any) => page.evaluate(async () => [...new Uint8Array(await (await (window as any).__saved.getFile()).arrayBuffer())]);

test.beforeEach(async ({ page }) => openApp(page));

test.describe('chromium: stream to disk', () => {
  test.skip(({ browserName }) => browserName !== 'chromium');
  test.beforeEach(async ({ page }) => {
    await stubPicker(page);
    await dropFixture(page, 'sales.csv');
    await expect(page.locator('.sidebar .table-name', { hasText: 'sales' })).toBeVisible();
  });

  test('csv export writes header and all rows', async ({ page }) => {
    await runSql(page, 'SELECT * FROM sales ORDER BY id');
    await page.locator('#export-csv').click();
    await expect(page.locator('#export-status')).toHaveText('5 rows written');
    const lines = (await savedText(page)).trimEnd().split('\n');
    expect(lines[0]).toBe('id,region,amount');
    expect(lines).toHaveLength(6);
  });

  test('parquet export round-trips and warns about memory', async ({ page }) => {
    await runSql(page, 'SELECT * FROM sales');
    await page.locator('#export-parquet').click();
    await expect(page.locator('.toast')).toContainText('Large Parquet exports may run out of memory');
    await expect(page.locator('#export-status')).toHaveText('5 rows written');
    const bytes = await savedBytes(page);
    expect(String.fromCharCode(...bytes.slice(0, 4))).toBe('PAR1');
    const view = await page.evaluate(async (b) => (await (window as any).__engine.addFile(new File([new Uint8Array(b)], 'result.parquet'))).viewName, bytes);
    await runSql(page, `SELECT count(*) FROM ${view}`);
    await expect(page.locator('.grid-row')).toHaveText('5');
  });

  test('exports the full result, not just loaded rows, and closes the grid stream', async ({ page }) => {
    await runSql(page, 'SELECT * FROM range(250000)');
    await page.locator('#export-csv').click();
    await expect(page.locator('#export-status')).toHaveText('250,000 rows written', { timeout: 30_000 });
    expect((await savedText(page)).trimEnd().split('\n')).toHaveLength(250_001);
    await expect(page.locator('#load-more')).toBeHidden();
    await expect(page.locator('#status')).toContainText('100,000 rows shown · stream closed');
    await expect(page.locator('.grid-row').first()).toBeVisible();
  });

  test('only the last statement is re-run', async ({ page }) => {
    await runSql(page, 'CREATE TABLE e AS SELECT 1 x; SELECT * FROM e');
    await page.locator('#export-csv').click();
    await expect(page.locator('#export-status')).toHaveText('1 row written');
    await expect(page.locator('.toast.error')).toHaveCount(0);
  });

  test('a running export can be cancelled', async ({ page }) => {
    await runSql(page, 'SELECT * FROM range(30000000)');
    await page.locator('#export-csv').click();
    await expect(page.locator('#export-status')).toContainText('rows written');
    await page.locator('#export-cancel').click();
    await expect(page.locator('#export-status')).toHaveText('Export cancelled', { timeout: 10_000 });
    await expect(page.locator('#export-cancel')).toBeHidden();
    await expect(page.locator('#export-csv')).toBeEnabled();
  });

  test('dismissing the save dialog does nothing', async ({ page }) => {
    await page.evaluate(() => ((window as any).showSaveFilePicker = async () => { throw new DOMException('cancelled', 'AbortError'); }));
    await runSql(page, 'SELECT 1');
    await page.locator('#export-csv').click();
    await expect(page.locator('#export-csv')).toBeEnabled();
    await expect(page.locator('.toast.error')).toHaveCount(0);
    await expect(page.locator('#export-status')).toHaveText('');
  });
});

test.describe('browsers without a save picker (Firefox, Safari): in-memory download', () => {
  test.beforeEach(async ({ page }) => {
    await page.evaluate(() => delete (window as any).showSaveFilePicker);
  });

  test('csv export downloads result.csv', async ({ page }) => {
    await addFixture(page, 'sales.csv');
    await runSql(page, 'SELECT * FROM sales');
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#export-csv').click()]);
    expect(download.suggestedFilename()).toBe('result.csv');
    const text = await (await download.createReadStream()).toArray().then((chunks) => Buffer.concat(chunks).toString());
    expect(text.trimEnd().split('\n')).toHaveLength(6);
  });

  test('parquet export downloads result.parquet', async ({ page }) => {
    await runSql(page, 'SELECT 1 AS a');
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#export-parquet').click()]);
    expect(download.suggestedFilename()).toBe('result.parquet');
    const bytes = await (await download.createReadStream()).toArray().then((chunks) => Buffer.concat(chunks));
    expect(bytes.subarray(0, 4).toString()).toBe('PAR1');
  });
});
