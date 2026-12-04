import { addFixture, expect, openApp, query, test } from './helpers';

test.beforeEach(async ({ page }) => openApp(page));

test('csv file becomes a queryable view in the catalog', async ({ page }) => {
  expect(await addFixture(page, 'sales.csv')).toBe('sales');
  const catalog = await page.evaluate(() => (window as any).__engine.catalog());
  const sales = catalog.find((t: any) => t.name === 'sales');
  expect(sales).toMatchObject({ kind: 'view', fromFile: true });
  expect(sales.columns.map((c: any) => c.name)).toEqual(['id', 'region', 'amount']);
  expect(await query(page, 'SELECT count(*) FROM sales')).toEqual([['5']]);
});

test('same file twice gets a second view name', async ({ page }) => {
  await addFixture(page, 'sales.csv');
  expect(await addFixture(page, 'sales.csv')).toBe('sales_2');
  expect(await query(page, 'SELECT (SELECT count(*) FROM sales) + (SELECT count(*) FROM sales_2)')).toEqual([['10']]);
});

test('awkward file names become valid identifiers', async ({ page }) => {
  expect(await addFixture(page, 'sales.csv', 'My Sales (2024).csv')).toBe('my_sales_2024');
  expect(await query(page, 'SELECT count(*) FROM my_sales_2024')).toEqual([['5']]);
});

for (const [fixture, view] of [['people.tsv', 'people'], ['users.parquet', 'users'], ['events.ndjson', 'events']]) {
  test(`${fixture} is readable`, async ({ page }) => {
    await addFixture(page, fixture);
    expect(await query(page, `SELECT count(*) FROM ${view}`)).toEqual([['3']]);
  });
}

test('unsupported extension is rejected', async ({ page }) => {
  const err = await page.evaluate(async () => {
    try {
      await (window as any).__engine.addFile(new File(['x'], 'notes.xlsx'));
      return null;
    } catch (e) {
      return (e as Error).name;
    }
  });
  expect(err).toBe('UnsupportedFileError');
});

test('tables created with SQL appear in the catalog', async ({ page }) => {
  await query(page, 'CREATE TABLE t AS SELECT 1 x');
  const catalog = await page.evaluate(() => (window as any).__engine.catalog());
  expect(catalog.find((t: any) => t.name === 't')).toMatchObject({ kind: 'table', fromFile: false, columns: [{ name: 'x', type: 'INTEGER' }] });
});

test('removing a file drops its view', async ({ page }) => {
  await addFixture(page, 'sales.csv');
  await page.evaluate(() => (window as any).__engine.removeFile('sales'));
  const catalog = await page.evaluate(() => (window as any).__engine.catalog());
  expect(catalog.find((t: any) => t.name === 'sales')).toBeUndefined();
  await expect(query(page, 'SELECT * FROM sales')).rejects.toThrow();
  expect(await page.evaluate(() => (window as any).__engine.files().length)).toBe(0);
});
