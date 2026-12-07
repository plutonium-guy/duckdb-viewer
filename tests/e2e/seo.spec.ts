import { expect, test } from './helpers';

const SITE = 'https://plutonium-guy.github.io/duckdb-viewer/';

test('home page has search and social metadata', async ({ page }) => {
  await page.goto('./');
  const title = await page.title();
  for (const word of ['DuckDB Viewer', 'SQL', 'CSV', 'Parquet']) expect(title).toContain(word);
  const meta = (sel: string) => page.locator(sel).first().getAttribute('content');
  expect((await meta('meta[name="description"]'))!.length).toBeGreaterThan(80);
  expect(await page.locator('link[rel="canonical"]').getAttribute('href')).toBe(SITE);
  expect(await meta('meta[property="og:title"]')).toBeTruthy();
  expect(await meta('meta[property="og:image"]')).toBe(`${SITE}og-image.png`);
  expect(await meta('meta[name="twitter:card"]')).toBe('summary_large_image');
  expect(await page.locator('link[rel="icon"]').first().getAttribute('href')).toBeTruthy();
  const ld = JSON.parse((await page.locator('script[type="application/ld+json"]').textContent())!);
  expect(ld).toMatchObject({ '@type': 'WebApplication', url: SITE, offers: { price: '0' } });
});

test('social image, sitemap and icons are served', async ({ page, request }) => {
  await page.goto('./');
  const base = page.url();
  for (const path of ['og-image.png', 'icons/icon-192.png', 'icons/icon-512.png']) {
    const res = await request.get(new URL(path, base).href);
    expect(res.status(), path).toBe(200);
    expect(res.headers()['content-type']).toContain('image/png');
  }
  const sitemap = await (await request.get(new URL('sitemap.xml', base).href)).text();
  expect(sitemap).toContain(`<loc>${SITE}</loc>`);
  expect(sitemap).toContain(`<loc>${SITE}about/</loc>`);
});

test('about page is static, indexable text that links to the app', async ({ page }) => {
  await page.goto('./about/');
  await expect(page.locator('h1')).toContainText(/SQL/i);
  expect((await page.locator('main').innerText()).length).toBeGreaterThan(1200);
  expect(await page.locator('link[rel="canonical"]').getAttribute('href')).toBe(`${SITE}about/`);
  await page.locator('a.cta').first().click();
  await expect(page.locator('#run')).toBeVisible({ timeout: 30_000 });
  await page.locator('a', { hasText: 'About' }).click();
  await expect(page).toHaveURL(/\/about\/$/);
});
