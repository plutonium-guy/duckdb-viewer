import { expect, test } from './helpers';

test.beforeEach(async ({ page }) => {
  await page.goto('/?grid-demo');
  await page.locator('.grid-row').first().waitFor();
});

test('only a window of rows is in the DOM', async ({ page }) => {
  expect(await page.locator('.grid-row').count()).toBeLessThan(200);
});

test('scrolling to the bottom shows the last row', async ({ page }) => {
  await page.locator('.grid-body').evaluate((el) => (el.scrollTop = el.scrollHeight));
  await expect(page.locator('.grid-row', { hasText: 'row 199999' })).toBeVisible({ timeout: 500 });
});

test('header shows column name and type', async ({ page }) => {
  const amount = page.locator('.grid-header .col', { hasText: 'amount' });
  await expect(amount).toContainText('DOUBLE');
});

test('NULL cells are marked', async ({ page }) => {
  await expect(page.locator('.cell.null').first()).toHaveText('NULL');
});

test('long strings carry their full value and copy on double-click', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const cell = page.locator('.grid-row').first().locator('.cell').nth(4);
  const full = await cell.getAttribute('title');
  expect(full?.length).toBeGreaterThan(200);
  await cell.dblclick();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(full);
});

test('header column resizes by dragging its edge', async ({ page }) => {
  const col = page.locator('.grid-header .col').first();
  const before = (await col.boundingBox())!.width;
  const handle = col.locator('.resize');
  const box = (await handle.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 80, box.y + box.height / 2);
  await page.mouse.up();
  expect((await col.boundingBox())!.width).toBeGreaterThan(before + 50);
  const firstCell = page.locator('.grid-row').first().locator('.cell').first();
  expect(Math.round((await firstCell.boundingBox())!.width)).toBe(Math.round((await col.boundingBox())!.width));
});
