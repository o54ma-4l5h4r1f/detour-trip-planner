import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import { FIXTURE, SYNTH, upload, QUIET } from './helpers';

const SHOTS = 'e2e/screenshots';
fs.mkdirSync(SHOTS, { recursive: true });

const rows = (page: import('@playwright/test').Page) => page.locator('.crow');

test('fixture: countries, border, cities, type filter, screenshots', async ({ page }) => {
  await page.goto(QUIET);
  await page.screenshot({ path: `${SHOTS}/import-light-1440.png` });
  await page.locator('#file').setInputFiles(FIXTURE);
  await expect(page.locator('.note.ok')).toContainText('18 without coordinates');
  await page.screenshot({ path: `${SHOTS}/import-done-light-1440.png` });
  await expect(page.locator('#panel .card')).toBeVisible({ timeout: 20_000 });

  // final per-country counts after country resolution
  await expect(rows(page)).toHaveCount(8);
  const counts: Record<string, number> = {};
  for (const r of await rows(page).all()) {
    counts[(await r.locator('.cc').innerText()).trim()] = Number((await r.locator('.mono').innerText()).trim());
  }
  fs.writeFileSync(`${SHOTS}/counts.json`, JSON.stringify(counts));
  console.log('COUNTS', JSON.stringify(counts));
  expect(Object.values(counts).reduce((a, b) => a + b, 0)).toBe(153);
  expect(counts).toMatchObject({ MY: 49, TR: 40, JO: 23, QA: 20, TN: 10, IS: 5, ZA: 4, TH: 2 });

  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${SHOTS}/explore-light-1440.png` });

  // select a country: border layer + city chips
  await rows(page).filter({ hasText: 'Türkiye' }).or(rows(page).filter({ hasText: 'Turkey' })).first().click();
  await expect(page.locator('.chips .chip').first()).toBeVisible();
  await expect.poll(() => page.locator('.leaflet-overlay-pane path.leaflet-interactive').count()).toBeGreaterThan(0);
  await expect(page.locator('.crow.on')).toHaveCount(1);

  // hover a chip: labelled ring
  await page.locator('.chips .chip').first().hover();
  await expect(page.locator('.leaflet-tooltip.halo')).toBeVisible();
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${SHOTS}/explore-country-light-1440.png` });
  await page.mouse.move(700, 500);

  // type filter
  const before = await page.locator('.lbl', { hasText: /In this trip/ }).innerText();
  await page.locator('.chips[aria-label="Type"] .chip').first().click();
  await expect(page.locator('.chips[aria-label="Type"] .chip.on')).toHaveCount(1);
  expect(await page.locator('.lbl', { hasText: /In this trip/ }).innerText()).not.toBe(before);

  // unresolved notice
  await expect(page.locator('.note', { hasText: 'saved by name only' })).toContainText('18');
  await page.locator('.note').getByRole('button', { name: 'Show', exact: true }).click();
  await expect(page.locator('.orphans a').first()).toHaveAttribute('target', '_blank');

  // dark + other size
  await page.locator('.tbtn', { hasText: 'Dark mode' }).click();
  await expect(page.locator('body')).toHaveAttribute('data-theme', 'dark');
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${SHOTS}/explore-dark-1440.png` });
  await page.setViewportSize({ width: 900, height: 700 });
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${SHOTS}/explore-dark-900.png` });
  await page.locator('.tbtn', { hasText: 'Light mode' }).click();
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${SHOTS}/explore-light-900.png` });
  await page.goto(QUIET);
  await page.screenshot({ path: `${SHOTS}/import-light-900.png` });
  await page.locator('.tbtn', { hasText: 'Light mode' }).waitFor({ state: 'detached' }).catch(() => undefined);
});

test('search non-Latin, must-see persists after reload, popup', async ({ page }) => {
  await upload(page, SYNTH);
  await page.locator('#q').fill('الاختبار');
  await expect(page.locator('.prow')).toHaveCount(1);
  await page.locator('#q').fill('cicek');
  await expect(page.locator('.prow')).toHaveCount(1);
  await page.locator('#q').fill('');
  await expect(page.locator('.prow')).toHaveCount(3);

  await page.locator('.prow', { hasText: 'Sample Museum' }).locator('.star').click();
  await expect(page.locator('.prow', { hasText: 'Sample Museum' }).locator('.star')).toHaveAttribute('aria-pressed', 'true');

  // click row -> popup with category override + maps link
  await page.locator('.prow', { hasText: 'Sample Museum' }).click();
  await expect(page.locator('.leaflet-popup .pop h3')).toHaveText('Sample Museum');
  await expect(page.locator('.leaflet-popup a[target=_blank]')).toHaveAttribute('href', /google\.com\/maps/);
  await page.locator('.leaflet-popup select').selectOption('cafe');
  await expect(page.locator('.prow', { hasText: 'Sample Museum' })).toContainText('Café');
  await page.locator('.leaflet-popup button', { hasText: 'Stay here' }).click();
  await expect(page.locator('.leaflet-popup button', { hasText: 'Stay here' })).toHaveAttribute('aria-pressed', 'true');

  await page.waitForTimeout(600); // debounce
  await page.reload();
  await expect(page.locator('#panel .card')).toBeVisible();
  const row = page.locator('.prow', { hasText: 'Sample Museum' });
  await expect(row.locator('.star')).toHaveAttribute('aria-pressed', 'true');
  await expect(row).toContainText('Café');

  // nothing in IndexedDB / localStorage / cookies (theme excepted)
  const stores = await page.evaluate(async () => ({
    ls: Object.keys(localStorage).filter((k) => k !== 'detour:theme'),
    dbs: (await indexedDB.databases()).length,
    cookies: document.cookie,
  }));
  expect(stores).toEqual({ ls: [], dbs: 0, cookies: '' });
});

test('a brand-new browser context starts empty on Import', async ({ page, browser }) => {
  await upload(page, SYNTH);
  await page.waitForTimeout(600);
  const ctx = await browser.newContext();
  const p2 = await ctx.newPage();
  await p2.goto(page.url().split('#')[0] ?? QUIET);
  await expect(p2.locator('.dz')).toBeVisible();
  await expect(p2.locator('#panel')).toHaveCount(0);
  await ctx.close();
});

test('invalid file shows a clear error', async ({ page }) => {
  await page.goto(QUIET);
  await page.locator('#file').setInputFiles({ name: 'x.json', mimeType: 'application/json', buffer: Buffer.from('{"hello":1}') });
  await expect(page.locator('[role=alert]')).toContainText(/GeoJSON|Takeout/);
});

test('?synthetic=600 renders clusters and stays windowed', async ({ page }) => {
  await page.goto(QUIET + '&synthetic=600');
  await expect(page.locator('#panel .card')).toBeVisible();
  await expect(page.locator('.cluster').first()).toBeVisible({ timeout: 15_000 });
  const drawn = await page.evaluate(() => window.__detourMap?.drawn() ?? 0);
  expect(drawn).toBeGreaterThan(0);
  expect(drawn).toBeLessThan(300);
  expect(await page.locator('.prow').count()).toBeLessThan(80); // windowed list
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${SHOTS}/synthetic-600.png` });
  // zoom into a cluster
  await page.locator('.cluster').first().click();
  await page.waitForTimeout(900);
  expect(await page.evaluate(() => window.__detourMap?.zoom() ?? 0)).toBeGreaterThan(3);
});
