import { dropFixture, expect, test } from './helpers';

async function runViaUi(page: any, sql: string) {
  await page.locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type(sql);
  await page.locator('#run').click();
  await expect(page.locator('#run')).toBeEnabled({ timeout: 30_000 });
}

test('works offline after one online visit, using only same-origin assets', async ({ page, context }) => {
  await page.goto('./');
  await expect(page.locator('#run')).toBeVisible({ timeout: 30_000 });
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  // Let the service worker finish precaching, then make sure it controls the page.
  await page.waitForFunction(async () => (await caches.keys()).length > 0 && navigator.serviceWorker.controller !== null, null, { timeout: 60_000 }).catch(async () => {
    await page.reload();
  });

  await context.setOffline(true);
  await page.reload();
  await expect(page.locator('#run')).toBeVisible({ timeout: 30_000 });

  await dropFixture(page, 'events.ndjson');
  await dropFixture(page, 'users.parquet');
  await expect(page.locator('.sidebar .table-name', { hasText: 'users' })).toBeVisible();
  await runViaUi(page, 'SELECT (SELECT count(*) FROM events) + (SELECT count(*) FROM users) AS n');
  await expect(page.locator('#error')).toBeHidden();
  await expect(page.locator('.grid-row')).toHaveText('6');
});

test('is installable', async ({ page, request }) => {
  await page.goto('./');
  const href = await page.locator('link[rel="manifest"]').getAttribute('href');
  expect(href).toBeTruthy();
  const manifest = await (await request.get(href!)).json();
  expect(manifest).toMatchObject({ name: 'DuckDB Viewer', display: 'standalone' });
});
