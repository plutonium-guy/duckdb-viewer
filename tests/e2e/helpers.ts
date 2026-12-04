import { test as base, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

/** Every e2e test blocks third-party network and fails if anything tried to reach it. */
export const test = base.extend<{ external: string[] }>({
  external: [
    async ({ context }, use) => {
      const external: string[] = [];
      await context.route(/^(?!http:\/\/localhost[:/]).*/, (route) => {
        external.push(route.request().url());
        return route.abort();
      });
      await use(external);
      expect(external, 'third-party requests').toEqual([]);
    },
    { auto: true },
  ],
});
export { expect };

export async function openApp(page: Page): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(() => (window as any).__engine !== undefined, null, { timeout: 30_000 });
}

export function fixtureBytes(name: string): number[] {
  return [...fs.readFileSync(path.resolve('tests/fixtures', name))];
}

/** Calls `__engine.addFile` with a File built from a fixture; returns the FileEntry's view name. */
export async function addFixture(page: Page, fixture: string, asName = fixture): Promise<string> {
  return page.evaluate(
    async ({ bytes, asName }) => {
      const file = new File([new Uint8Array(bytes)], asName);
      return (await (window as any).__engine.addFile(file)).viewName as string;
    },
    { bytes: fixtureBytes(fixture), asName },
  );
}

/** Runs SQL through the engine and returns all rows (bigint → string for transport). */
export async function query(page: Page, sql: string): Promise<unknown[][]> {
  return page.evaluate(async (sql) => {
    const h = await (window as any).__engine.run(sql);
    const page = await h.fetch(1_000_000);
    return JSON.parse(JSON.stringify(page.rows, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)));
  }, sql);
}

/** Simulates dropping a fixture file onto the window. */
export async function dropFixture(page: Page, fixture: string, asName = fixture): Promise<void> {
  await page.evaluate(
    ({ bytes, asName }) => {
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array(bytes)], asName));
      document.body.dispatchEvent(new DragEvent('dragenter', { dataTransfer: dt, bubbles: true }));
      document.body.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
    },
    { bytes: fixtureBytes(fixture), asName },
  );
}

/** Replaces the editor buffer and runs it with the Run button. */
export async function runSql(page: Page, sql: string): Promise<void> {
  await page.evaluate((sql) => (window as any).__app.editor.setText(sql), sql);
  await page.locator('#run').click();
  await expect(page.locator('#run')).toBeEnabled({ timeout: 30_000 });
}
