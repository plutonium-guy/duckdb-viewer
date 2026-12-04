import { dropFixture, expect, openApp, test } from './helpers';

const LONG = 'SELECT sum(hash(i)) FROM range(10000000000) t(i)';

test.beforeEach(async ({ page }) => openApp(page));

async function startLong(page: any) {
  await page.evaluate((sql: string) => (window as any).__app.editor.setText(sql), LONG);
  await page.locator('#run').click();
  await expect(page.locator('#cancel')).toBeVisible();
  await page.waitForTimeout(300);
}

test('soft cancel stops a long query', async ({ page }) => {
  await startLong(page);
  await page.locator('#cancel').click();
  await expect(page.locator('#status')).toHaveText('Cancelled', { timeout: 3000 });
  await expect(page.locator('#run')).toBeEnabled();
  await expect(page.locator('#error')).toBeHidden();
  await page.evaluate(() => (window as any).__app.editor.setText('SELECT 1'));
  await page.locator('#run').click();
  await expect(page.locator('#status')).toHaveText(/^1 row/);
});

test('force stop restarts the engine and keeps dropped files', async ({ page }) => {
  await dropFixture(page, 'sales.csv');
  await expect(page.locator('.sidebar .table-name', { hasText: 'sales' })).toBeVisible();
  await page.evaluate(() => (window as any).__app.editor.setText('CREATE TABLE t AS SELECT 1'));
  await page.locator('#run').click();
  await expect(page.locator('.sidebar .table-name:text-is("t")')).toBeVisible();

  await page.evaluate(() => ((window as any).__engine.cancel = async () => {}));
  await startLong(page);
  await page.locator('#cancel').click();
  await expect(page.locator('#cancel')).toHaveText('Force stop', { timeout: 4000 });
  await page.locator('#cancel').click();
  await expect(page.locator('.toast')).toContainText('Tables created with SQL were lost');
  await expect(page.locator('#status')).toHaveText('Cancelled');
  await expect(page.locator('#run')).toBeEnabled();
  await expect(page.locator('.sidebar .table-name:text-is("t")')).toHaveCount(0);

  await page.evaluate(() => (window as any).__app.editor.setText('SELECT count(*) FROM sales'));
  await page.locator('#run').click();
  await expect(page.locator('.grid-row')).toHaveText('5');
});
