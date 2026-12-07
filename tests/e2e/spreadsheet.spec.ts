import { expect, openApp, runSql, test } from './helpers';

test.beforeEach(async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/');
  await page.evaluate(() => {
    localStorage.clear();
    indexedDB.deleteDatabase('duckdb-viewer');
  });
  await openApp(page);
  await runSql(page, "SELECT i AS n, i * 1.5 AS x, 'r' || i AS label FROM range(1, 6) t(i)");
  await expect(page.locator('.grid-row')).toHaveCount(5);
});

const cell = (page: any, r: number, c: number) => page.locator(`.grid-row[data-r="${r}"] .cell[data-c="${c}"]`);
const clipboard = (page: any) => page.evaluate(() => navigator.clipboard.readText());

test('rows are numbered without changing row text', async ({ page }) => {
  await expect(page.locator('.grid-row').first().locator('.rownum')).toHaveAttribute('data-n', '1');
  await expect(page.locator('.grid-row').first()).toHaveText('11.5r1');
});

test('drag selects a range and the status bar shows Excel-style totals', async ({ page }) => {
  await cell(page, 0, 0).hover();
  await page.mouse.down();
  await cell(page, 2, 1).hover();
  await page.mouse.up();
  await expect(page.locator('.cell.sel')).toHaveCount(6);
  // n: 1,2,3  x: 1.5,3,4.5 → sum 15, avg 2.5
  await expect(page.locator('#selection-stats')).toHaveText(/3 × 2\s+Average 2\.5\s+Count 6\s+Sum 15\s+Min 1\s+Max 4\.5/);
});

test('shift-click extends, ⌘/Ctrl+C copies TSV, ⇧ adds headers', async ({ page }) => {
  await cell(page, 0, 1).click();
  await cell(page, 1, 2).click({ modifiers: ['Shift'] });
  await page.keyboard.press('ControlOrMeta+c');
  await expect.poll(() => clipboard(page)).toBe('1.5\tr1\n3.0\tr2');
  await page.keyboard.press('ControlOrMeta+Shift+c');
  await expect.poll(() => clipboard(page)).toBe('x\tlabel\n1.5\tr1\n3.0\tr2');
});

test('keyboard moves the active cell; ⌘/Ctrl+A selects all; header selects a column', async ({ page }) => {
  await cell(page, 0, 0).click();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowRight');
  await expect(cell(page, 1, 1)).toHaveClass(/active/);
  await page.keyboard.press('Shift+ArrowDown');
  await expect(page.locator('.cell.sel')).toHaveCount(2);
  await page.keyboard.press('ControlOrMeta+a');
  await expect(page.locator('.cell.sel')).toHaveCount(15);
  await page.locator('.grid-header .col', { hasText: 'label' }).locator('.name').click();
  await expect(page.locator('.cell.sel')).toHaveCount(5);
  await expect(page.locator('#selection-stats')).toHaveText(/5 × 1\s+Count 5$/);
});

test('header sort re-runs the query sorted over the full result, then clears', async ({ page }) => {
  const sortBtn = page.locator('.grid-header .col', { hasText: 'x' }).locator('.sort');
  await sortBtn.click();
  await expect(cell(page, 0, 0)).toHaveText('1');
  await expect(sortBtn).toHaveText('▲');
  await sortBtn.click();
  await expect(cell(page, 0, 0)).toHaveText('5');
  await expect(sortBtn).toHaveText('▼');
  await sortBtn.click();
  await expect(cell(page, 0, 0)).toHaveText('1');
  await expect(sortBtn).toHaveText('⇅');
  // Sorting does not add history entries.
  await expect(page.locator('.history-item')).toHaveCount(1);
});

test('sorting is off for results that cannot be re-run safely', async ({ page }) => {
  await runSql(page, 'CREATE TABLE t AS SELECT 1 AS a');
  await expect(page.locator('.grid-header .sort')).toHaveCount(0);
});

test('filter box searches every column in DuckDB and combines with sort', async ({ page }) => {
  await page.locator('#filter').fill('R');
  await expect(page.locator('.grid-row')).toHaveCount(5);
  await page.locator('#filter').fill('r3');
  await expect(page.locator('.grid-row')).toHaveCount(1);
  await expect(cell(page, 0, 2)).toHaveText('r3');
  await page.locator('#filter').fill('4.5');
  await expect(page.locator('.grid-row')).toHaveCount(1);
  await page.locator('#filter').fill('');
  await expect(page.locator('.grid-row')).toHaveCount(5);
  await page.locator('.grid-header .col', { hasText: 'n' }).first().locator('.sort').click();
  await page.locator('.grid-header .col', { hasText: 'n' }).first().locator('.sort').click();
  await page.locator('#filter').fill('r');
  await expect(cell(page, 0, 0)).toHaveText('5');
  await expect(page.locator('.history-item')).toHaveCount(1);
});

test('column profile shows counts, range and top values', async ({ page }) => {
  await page.locator('.grid-header .col', { hasText: 'label' }).locator('.info').click();
  const profile = page.locator('.profile');
  await expect(profile).toContainText('Distinct5');
  await expect(profile).toContainText('Min' + 'r1');
  await expect(profile).toContainText('Max' + 'r5');
  await page.keyboard.press('Escape');
  await expect(profile).toBeHidden();
});

test('double-clicking a column edge auto-fits its width', async ({ page }) => {
  const col = page.locator('.grid-header .col', { hasText: 'label' });
  const before = (await col.boundingBox())!.width;
  await col.locator('.resize').dblclick();
  await expect.poll(async () => (await col.boundingBox())!.width).toBeLessThan(before);
});

test('maximize hides the editor and restores it', async ({ page }) => {
  await page.locator('#maximize').click();
  await expect(page.locator('.editor-pane')).toBeHidden();
  await page.locator('#maximize').click();
  await expect(page.locator('.editor-pane')).toBeVisible();
});
