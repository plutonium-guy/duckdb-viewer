import { test, expect } from '@playwright/test';

test('engine boots and answers a query', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => (window as any).__engine !== undefined, null, { timeout: 30_000 }).catch(() => {});
  const v = await page.evaluate(async () => {
    const h = await (window as any).__engine.run('SELECT 42 AS answer');
    return (await h.fetch(10)).rows;
  });
  expect(v).toEqual([[42]]);
});
