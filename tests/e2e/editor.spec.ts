import { expect, test } from './helpers';

const runs = (page: any) => page.evaluate(() => (window as any).__runs as string[]);

test.beforeEach(async ({ page }) => {
  await page.goto('/?editor-demo');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.locator('.cm-content').waitFor();
});

for (const key of ['Meta+Enter', 'Control+Enter']) {
  test(`${key} runs the whole buffer`, async ({ page }) => {
    await page.locator('.cm-content').click();
    await page.keyboard.type('SELECT 1');
    await page.keyboard.press(key);
    expect(await runs(page)).toEqual(['SELECT 1']);
  });
}

test('runs only the selection when there is one', async ({ page }) => {
  await page.locator('.cm-content').click();
  await page.keyboard.type('SELECT 1;\nSELECT 2');
  await page.keyboard.press('Shift+Home');
  await page.keyboard.press('Meta+Enter');
  expect(await runs(page)).toEqual(['SELECT 2']);
});

test('autocompletes columns and tables from the schema', async ({ page }) => {
  await page.evaluate(() =>
    (window as any).__editor.setSchema([{ name: 'sales', kind: 'view', fromFile: true, columns: [{ name: 'region', type: 'VARCHAR' }, { name: 'amount', type: 'DOUBLE' }] }]),
  );
  await page.locator('.cm-content').click();
  await page.keyboard.type('SELECT reg');
  await expect(page.locator('.cm-tooltip-autocomplete')).toContainText('region');
  await page.keyboard.press('Escape');
  await page.keyboard.type(' FROM sa');
  await expect(page.locator('.cm-tooltip-autocomplete')).toContainText('sales');
});

test('insertAtCursor and setText change the buffer', async ({ page }) => {
  await page.evaluate(() => {
    const ed = (window as any).__editor;
    ed.setText('SELECT  FROM t');
    ed.insertAtCursor('x');
  });
  expect(await page.evaluate(() => (window as any).__editor.getText())).toBe('SELECT  FROM tx');
});

test('draft survives a reload', async ({ page }) => {
  await page.locator('.cm-content').click();
  await page.keyboard.type('SELECT 42');
  await page.waitForTimeout(700);
  await page.reload();
  await expect(page.locator('.cm-content')).toHaveText('SELECT 42');
});
