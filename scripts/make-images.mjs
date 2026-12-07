// Renders the social preview image and PNG app icons into public/ with headless Chromium.
// Run: node scripts/make-images.mjs  (outputs are committed; re-run after changing the design)
import { chromium } from '@playwright/test';
import fs from 'node:fs';

const icon = fs.readFileSync('public/icons/icon.svg', 'utf8');
const iconUri = `data:image/svg+xml;base64,${Buffer.from(icon).toString('base64')}`;

const card = `<!doctype html><html><head><style>
  body { margin: 0; width: 1200px; height: 630px; font-family: Inter, -apple-system, 'Segoe UI', sans-serif;
    background: radial-gradient(900px 500px at 85% 10%, #3a2f0a 0%, transparent 60%), #0d0f13; color: #e8eaef;
    display: flex; flex-direction: column; justify-content: center; padding: 0 84px; box-sizing: border-box; }
  .top { display: flex; align-items: center; gap: 22px; }
  img { width: 92px; height: 92px; }
  h1 { font-size: 68px; margin: 0; letter-spacing: -0.03em; }
  h1 span { color: #fcd34d; }
  p { font-size: 32px; color: #b4bbc8; margin: 30px 0 34px; max-width: 980px; line-height: 1.35; }
  .chips { display: flex; gap: 14px; }
  .chips b { font: 600 22px ui-monospace, Menlo, monospace; padding: 10px 18px; border-radius: 12px; background: #1b1f27; border: 1px solid #343a47; color: #fcd34d; }
  code { position: absolute; right: 84px; bottom: 56px; font: 22px ui-monospace, Menlo, monospace; color: #6b7385; }
</style></head><body>
  <div class="top"><img src="${iconUri}"><h1><span>DuckDB</span> Viewer</h1></div>
  <p>Query CSV, Parquet &amp; JSON files with SQL, right in your browser. Private, offline, free.</p>
  <div class="chips"><b>CSV</b><b>Parquet</b><b>JSON</b><b>SQL</b><b>Excel-style grid</b></div>
  <code>SELECT * FROM 'your_data.parquet'</code>
</body></html>`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
await page.setContent(card);
await page.screenshot({ path: 'public/og-image.png' });
for (const size of [192, 512]) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<body style="margin:0;background:transparent"><img src="${iconUri}" style="width:${size}px;height:${size}px;display:block"></body>`);
  await page.screenshot({ path: `public/icons/icon-${size}.png`, omitBackground: true });
}
await browser.close();
console.log('wrote public/og-image.png, public/icons/icon-192.png, public/icons/icon-512.png');
