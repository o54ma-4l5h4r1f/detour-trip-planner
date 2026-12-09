import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import fs from 'node:fs';
import { mockApis, takeout } from './mocks';
import { QUIET, quietUrl } from './helpers';

const SHOTS = 'e2e/screenshots';
fs.mkdirSync(SHOTS, { recursive: true });

const turkey = (page: Page) => page.locator('.crow').filter({ hasText: /Türkiye|Turkey/ }).first();
const menuBtn = (page: Page) => page.getByRole('button', { name: 'Trip ▾' });
const item = (page: Page, name: string) => page.getByRole('menuitem', { name });

/** Background lookups stay off here (the plans must be reproducible); routing/weather are refused so travel is estimated. */
async function fresh(browser: Browser, baseURL: string | undefined): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    baseURL,
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  const page = await ctx.newPage();
  await mockApis(page, {});
  return { ctx, page };
}

async function makePlan(page: Page): Promise<void> {
  await page.goto(QUIET);
  await page.locator('#file').setInputFiles(takeout());
  await expect(page.locator('#panel .card')).toBeVisible({ timeout: 20_000 });
  await turkey(page).click();
  await page.locator('.steps button', { hasText: 'Trip setup' }).click();
  await expect(page.locator('#panel h1')).toHaveText('Shape the trip');
  await page.locator('.steps button', { hasText: 'Plan' }).click();
  await expect(page.getByTestId('plan-day').first()).toBeVisible();
  // a manual edit, so "identical" cannot be an accident of the automatic planner
  await page.locator('.tabs .tab', { hasText: 'Day 1' }).click();
  const first = (await page.getByTestId('stop').locator('.pn').first().innerText()).trim();
  await page.getByRole('combobox', { name: `Move ${first} to…` }).selectOption({ label: 'Day 2' });
  await expect(page.getByTestId('stop').locator('.pn', { hasText: first })).toHaveCount(0);
}

/** Every day: stop names with arrival times, plus the leftover. */
async function signature(page: Page): Promise<unknown> {
  const tabs = page.locator('.tabs .tab');
  const n = (await tabs.count()) - 2;
  const out: unknown[] = [];
  for (let d = 1; d <= n; d++) {
    await page.locator('.tabs .tab', { hasText: `Day ${d}` }).click();
    await expect(page.getByRole('region', { name: `Day ${d}` })).toBeVisible();
    out.push({
      names: (await page.getByTestId('stop').locator('.pn').allInnerTexts()).map((s) => s.trim()),
      times: await page.locator('.tl.gap:has([data-testid=stop]) > .t').allInnerTexts(),
    });
  }
  await page.locator('.tabs .tab').first().click();
  out.push(await page.getByTestId('leftover').innerText().catch(() => ''));
  return out;
}

test('export to a file, open it in a new browser: identical plan', async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const a = await fresh(browser, baseURL);
  await makePlan(a.page);
  const want = await signature(a.page);
  await a.page.screenshot({ path: `${SHOTS}/share-plan-light-1440.png` });

  // keyboard-operable menu
  await menuBtn(a.page).focus();
  await a.page.keyboard.press('ArrowDown');
  await expect(a.page.getByRole('menu', { name: 'Trip' })).toBeVisible();
  await expect(item(a.page, 'Save trip to file')).toBeFocused();
  await a.page.keyboard.press('ArrowDown');
  await expect(item(a.page, 'Copy share link')).toBeFocused();
  await a.page.keyboard.press('End');
  await expect(item(a.page, 'Start over')).toBeFocused();
  await a.page.keyboard.press('ArrowDown'); // the menu wraps around its items only
  await expect(item(a.page, 'Save trip to file')).toBeFocused();
  await a.page.keyboard.press('End');
  await expect(item(a.page, 'Start over')).toBeFocused();
  // the privacy link sits after the menu in the tab order (the lookup switch is disabled here: ?enrich=off), and Esc still returns to the trigger
  await a.page.keyboard.press('Tab');
  await expect(a.page.getByRole('link', { name: 'What is sent?' })).toBeFocused();
  await a.page.keyboard.press('Escape');
  await expect(a.page.getByRole('menu', { name: 'Trip' })).toHaveCount(0);
  await expect(menuBtn(a.page)).toBeFocused();

  await menuBtn(a.page).click();
  await a.page.screenshot({ path: `${SHOTS}/share-menu-light-1440.png` });
  const dl = a.page.waitForEvent('download');
  await item(a.page, 'Save trip to file').click();
  const download = await dl;
  expect(download.suggestedFilename()).toMatch(/^detour-[a-z0-9-]+-\d{4}-\d{2}-\d{2}\.json$/);
  const path = test.info().outputPath('trip.json');
  await download.saveAs(path);
  const json = JSON.parse(fs.readFileSync(path, 'utf8'));
  expect(json).toMatchObject({ version: 1, app: 'detour' });
  expect(Object.keys(json)).toEqual(expect.arrayContaining(['places', 'unresolved', 'selection', 'stays', 'settings', 'assignments', 'leftover', 'dwellOverrides', 'mustSee', 'categoryOverrides']));
  expect(JSON.stringify(json)).not.toContain('"plan"'); // derived state is not stored
  await a.ctx.close();

  // a brand-new browser context: import the file on the Import screen
  const b = await fresh(browser, baseURL);
  await b.page.goto(QUIET);
  await b.page.locator('#file').setInputFiles(path);
  await expect(b.page.getByTestId('plan-day').first()).toBeVisible({ timeout: 20_000 });
  expect(await signature(b.page)).toEqual(want);

  // ... and "Open trip file…" in the menu does the same
  await menuBtn(b.page).click();
  await item(b.page, 'Open trip file…').click();
  await b.page.locator('input[aria-label="Open a Detour trip file"]').setInputFiles(path);
  await expect(b.page.getByTestId('plan-day').first()).toBeVisible();
  expect(await signature(b.page)).toEqual(want);

  // a damaged file is refused with a message, the session stays
  await menuBtn(b.page).click();
  await item(b.page, 'Open trip file…').click();
  await b.page.locator('input[aria-label="Open a Detour trip file"]').setInputFiles({ name: 'x.json', mimeType: 'application/json', buffer: Buffer.from('{"app":"detour","version":1,"places":"nope"}') });
  await expect(b.page.getByRole('status').filter({ hasText: /damaged or not a Detour trip/ }).first()).toBeAttached();
  expect(await signature(b.page)).toEqual(want);
  await b.ctx.close();
});

test('share link: copy, open elsewhere, confirm, identical plan, fragment cleared', async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const a = await fresh(browser, baseURL);
  await makePlan(a.page);
  const want = await signature(a.page);
  await menuBtn(a.page).click();
  await item(a.page, 'Copy share link').click();
  await expect(a.page.getByRole('status').filter({ hasText: 'Link copied' }).first()).toBeAttached();
  const url = await a.page.evaluate(() => navigator.clipboard.readText());
  expect(url).toMatch(/#t=[A-Za-z0-9_-]+$/);
  console.log('SHARE_URL_CHARS', url.length);
  await a.ctx.close();

  const b = await fresh(browser, baseURL);
  await b.page.goto(quietUrl(url));
  const card = b.page.getByTestId('share-confirm');
  await expect(card).toContainText('Open shared trip?');
  await expect(card).toContainText(/\d+ places · 3 days in /);
  await expect(card).toContainText('never sent to any server');
  expect(b.page.url()).not.toContain('#t='); // cleared at once
  await b.page.waitForTimeout(600);
  await b.page.screenshot({ path: `${SHOTS}/share-confirm-light-1440.png` });
  await b.page.locator('.tbtn', { hasText: 'Dark mode' }).click();
  await b.page.screenshot({ path: `${SHOTS}/share-confirm-dark-1440.png` });
  await card.getByRole('button', { name: 'Open trip' }).click();
  await expect(b.page.getByTestId('plan-day').first()).toBeVisible();
  expect(b.page.url()).not.toContain('#t=');
  expect(await signature(b.page)).toEqual(want);

  // "Ignore" leaves everything alone
  const c = await fresh(browser, baseURL);
  await c.page.goto(quietUrl(url));
  await c.page.getByTestId('share-confirm').getByRole('button', { name: 'Ignore' }).click();
  await expect(c.page.getByTestId('share-confirm')).toHaveCount(0);
  await expect(c.page.locator('#dz')).toBeVisible();
  await b.ctx.close();
  await c.ctx.close();
});

test('a corrupt link shows an error and the app still works', async ({ browser, baseURL }) => {
  const a = await fresh(browser, baseURL);
  await a.page.goto(QUIET + '#t=AAAAnotavalidpayload');
  await expect(a.page.getByTestId('share-error')).toContainText('Couldn’t open that shared link');
  await a.page.screenshot({ path: `${SHOTS}/share-error-light-1440.png` });
  await a.page.getByTestId('share-error').getByRole('button', { name: 'Dismiss' }).click();
  await a.page.locator('#file').setInputFiles(takeout());
  await expect(a.page.locator('#panel .card')).toBeVisible({ timeout: 20_000 });
  await a.ctx.close();
});

test('start over asks first and leaves sessionStorage empty', async ({ browser, baseURL }) => {
  const a = await fresh(browser, baseURL);
  await a.page.goto(QUIET);
  await a.page.locator('#file').setInputFiles(takeout());
  await expect(a.page.locator('#panel .card')).toBeVisible({ timeout: 20_000 });
  await a.page.waitForTimeout(500);
  expect(await a.page.evaluate(() => sessionStorage.length)).toBeGreaterThan(0);
  await menuBtn(a.page).click();
  await item(a.page, 'Start over').click();
  await expect(a.page.getByRole('alertdialog')).toContainText('Clear this session?');
  await a.page.getByRole('button', { name: 'Cancel' }).click();
  await expect(a.page.locator('#panel .card')).toBeVisible();
  await menuBtn(a.page).click();
  await item(a.page, 'Start over').click();
  await a.page.getByRole('button', { name: 'Yes, start over' }).click();
  await expect(a.page.locator('#dz')).toBeVisible();
  await a.page.waitForTimeout(800); // past the debounced persistence
  expect(await a.page.evaluate(() => sessionStorage.length)).toBe(0);
  await expect(menuBtn(a.page)).toHaveCount(0); // no places: no menu
  await a.ctx.close();
});

for (const width of [1150, 900]) {
  test(`top bar with the Trip menu stays on one line at ${width}px`, async ({ browser, baseURL }) => {
    const a = await fresh(browser, baseURL);
    await a.page.setViewportSize({ width, height: 800 });
    await a.page.goto(QUIET);
    await a.page.locator('#file').setInputFiles(takeout());
    await expect(a.page.locator('#panel .card')).toBeVisible({ timeout: 20_000 });
    const m = await a.page.evaluate(() => {
      const top = document.getElementById('top')!;
      const kids = [...top.children].map((c) => c.getBoundingClientRect());
      return { overflow: top.scrollWidth - top.clientWidth, right: Math.max(...kids.map((k) => k.right)), mids: kids.map((k) => Math.round(k.top + k.height / 2)), vw: innerWidth };
    });
    console.log('TOPBAR', width, JSON.stringify(m));
    expect(m.right).toBeLessThanOrEqual(m.vw - 8);
    expect(Math.max(...m.mids) - Math.min(...m.mids)).toBeLessThanOrEqual(4); // one row, nothing wrapped
    await menuBtn(a.page).click();
    await a.page.screenshot({ path: `${SHOTS}/share-topbar-${width}.png` });
    const box = await a.page.locator('.tmenu').boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    await a.ctx.close();
  });
}
