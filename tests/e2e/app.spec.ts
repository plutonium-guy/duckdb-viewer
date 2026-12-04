import { dropFixture, expect, openApp, runSql, test } from './helpers';

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => {
    localStorage.clear();
    indexedDB.deleteDatabase('duckdb-viewer');
  });
  await openApp(page);
});

const sidebarTable = (page: any, name: string) => page.locator('.sidebar .table', { has: page.locator(`.table-name:text-is("${name}")`) });

test('dropped file appears in the sidebar and its names insert into the editor', async ({ page }) => {
  await dropFixture(page, 'sales.csv');
  const sales = sidebarTable(page, 'sales');
  await expect(sales).toBeVisible();
  await expect(sales.locator('.file-icon')).toBeVisible();
  await sales.locator('.table-name').click();
  await expect(sales.locator('.column', { hasText: 'amount' })).toContainText('DOUBLE');
  await sales.locator('.column-name', { hasText: 'region' }).click();
  expect(await page.evaluate(() => (window as any).__app.editor.getText())).toContain('region');
});

test('query results, status and history', async ({ page }) => {
  await dropFixture(page, 'sales.csv');
  await expect(sidebarTable(page, 'sales')).toBeVisible();
  await runSql(page, 'SELECT region, sum(amount) FROM sales GROUP BY 1 ORDER BY 1');
  await expect(page.locator('.grid-row')).toHaveCount(2);
  await expect(page.locator('#status')).toHaveText(/^2 rows · first \d+ ms · total \d+ ms$/);
  await expect(page.locator('.history-item').first()).toContainText('SELECT region');
});

test('large results load 100k at a time', async ({ page }) => {
  await runSql(page, 'SELECT * FROM range(250000)');
  await expect(page.locator('#status')).toContainText('100,000+ rows');
  await expect(page.locator('#load-more')).toBeVisible();
  await page.locator('#load-more').click();
  await expect(page.locator('#status')).toContainText('200,000+ rows');
  await page.locator('#load-more').click();
  await expect(page.locator('#status')).toContainText('250,000 rows');
  await expect(page.locator('#load-more')).toBeHidden();
});

test('errors show inline and clear on the next good run', async ({ page }) => {
  await runSql(page, 'SELEC 1');
  await expect(page.locator('#error')).toContainText(/syntax error/i);
  await expect(page.locator('.grid-row')).toHaveCount(0);
  await runSql(page, 'SELECT 1');
  await expect(page.locator('#error')).toBeHidden();
  await expect(page.locator('.grid-row')).toHaveCount(1);
});

test('non-read-only result disables export and new tables appear', async ({ page }) => {
  await runSql(page, 'CREATE TABLE z AS SELECT 1');
  await expect(sidebarTable(page, 'z')).toBeVisible();
  await expect(sidebarTable(page, 'z').locator('.file-icon')).toHaveCount(0);
  await expect(page.locator('#export-csv')).toBeDisabled();
  await expect(page.locator('#export-csv')).toHaveAttribute('title', /read-only/);
  await runSql(page, 'SELECT 1');
  await expect(page.locator('#export-csv')).toBeEnabled();
});

test('comment-only script shows OK with no rows', async ({ page }) => {
  await runSql(page, '-- nothing');
  await expect(page.locator('#status')).toHaveText('OK · 0 rows');
});

test('unsupported files toast; awkward names are sanitized', async ({ page }) => {
  await dropFixture(page, 'sales.csv', 'notes.xlsx');
  await expect(page.locator('.toast')).toContainText('Unsupported file type: .xlsx');
  await dropFixture(page, 'sales.csv', 'My Sales (2024).csv');
  await expect(sidebarTable(page, 'my_sales_2024')).toBeVisible();
});

test('removing a file removes its table', async ({ page }) => {
  await dropFixture(page, 'sales.csv');
  await sidebarTable(page, 'sales').locator('.remove').click();
  await expect(sidebarTable(page, 'sales')).toHaveCount(0);
});

test('picking a history item loads it into the editor', async ({ page }) => {
  await runSql(page, 'SELECT 7');
  await runSql(page, 'SELECT 8');
  await page.locator('.history-item', { hasText: 'SELECT 7' }).click();
  expect(await page.evaluate(() => (window as any).__app.editor.getText())).toBe('SELECT 7');
});

test('open-file button feeds the file input', async ({ page }) => {
  await page.locator('#file-input').setInputFiles('tests/fixtures/people.tsv');
  await expect(sidebarTable(page, 'people')).toBeVisible();
});

test('editor shortcut runs the query', async ({ page }) => {
  await page.evaluate(() => (window as any).__app.editor.setText('SELECT 5'));
  await page.locator('.cm-content').click();
  await page.keyboard.press('Meta+Enter');
  await expect(page.locator('#status')).toHaveText(/^1 row · /);
});
