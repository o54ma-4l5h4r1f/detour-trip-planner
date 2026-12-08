import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { FIXTURE, QUIET } from './helpers';

const SHOTS = 'e2e/screenshots';
fs.mkdirSync(SHOTS, { recursive: true });
const HAVE_FIXTURE = fs.existsSync(FIXTURE);

const live = (page: Page) => page.locator('#live');
const countryRow = (page: Page) => page.locator('.crow').filter({ hasText: /Türkiye|Turkey/ }).first();

async function openSetup(page: Page): Promise<void> {
  await page.goto(QUIET);
  await page.locator('#file').setInputFiles(FIXTURE);
  await expect(page.locator('#panel .card')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('.crow')).toHaveCount(8);
  await countryRow(page).click();
  await expect(page.locator('.crow.on')).toHaveCount(1);
  await page.locator('.steps button', { hasText: 'Trip setup' }).click();
  await expect(page.locator('#panel h1')).toHaveText('Shape the trip');
  await expect(live(page)).toBeVisible();
}

test.describe('trip setup', () => {
  test.skip(!HAVE_FIXTURE, 'fixtures/Saved Places.json is not available');

  test('settings, stays, persistence, real routes, screenshots', async ({ page }) => {
    test.setTimeout(240_000);
    await openSetup(page);
    await page.waitForTimeout(1500);
    await page.screenshot({ path: `${SHOTS}/setup-light-1440.png` });
    await page.locator('#panel .pbody').evaluate((e) => (e.scrollTop = e.scrollHeight));
    await page.screenshot({ path: `${SHOTS}/setup-light-1440-bottom.png` });
    await page.locator('#panel .pbody').evaluate((e) => (e.scrollTop = 0));

    // days 3 -> 4 changes the live summary
    const before = await live(page).innerText();
    expect(before).toMatch(/in 3 days/);
    await page.getByRole('button', { name: 'More days' }).click();
    await expect(page.getByTestId('days')).toHaveText('4');
    await expect(live(page)).toContainText('in 4 days');
    expect(await live(page).innerText()).not.toBe(before);

    // the walking limit slider moves the summary and the big number
    const slider = page.getByRole('slider');
    await slider.fill('5');
    await expect(page.getByTestId('walk-out')).toHaveText('5');
    const atFive = await live(page).innerText();
    await slider.fill('60');
    await expect(page.getByTestId('walk-out')).toHaveText('60');
    await expect.poll(() => live(page).innerText()).not.toBe(atFive);
    await slider.fill('20');

    // meal breaks switch
    const meals = page.getByRole('switch', { name: /Meal breaks/ });
    await expect(meals).toHaveAttribute('aria-checked', 'true');
    await meals.click();
    await expect(meals).toHaveAttribute('aria-checked', 'false');

    // pace
    await page.getByRole('button', { name: 'Packed' }).click();
    await expect(page.getByRole('button', { name: 'Packed' })).toHaveAttribute('aria-pressed', 'true');

    // add a second stay by clicking an empty part of the map
    await page.getByRole('button', { name: '+ Add a stay' }).click();
    await expect(page.locator('body')).toHaveClass(/pick/);
    await expect(page.locator('#pickbar')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('body')).not.toHaveClass(/pick/);
    await page.getByRole('button', { name: '+ Add a stay' }).click();
    await page.locator('#map').click({ position: { x: 1415, y: 470 } });
    await expect(page.getByTestId('stay-row')).toHaveCount(2);
    await expect(page.getByTestId('stay-row').nth(1)).toContainText('Custom stay');
    await expect(page.locator('.leaflet-marker-icon .pin.stay')).toHaveCount(2);
    const night = page.getByTestId('from-night');
    const n0 = Number(await night.innerText());
    await page.getByRole('button', { name: /one night earlier/ }).click();
    await expect(night).toHaveText(String(n0 - 1));
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${SHOTS}/setup-two-stays-1440.png` });

    // keyboard move of a stay: arrows nudge, Esc restores
    const moveBtn = page.getByRole('button', { name: /Move stay 2/ });
    await moveBtn.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('body')).toHaveClass(/pick/);
    const pinBox = async () => (await page.locator('.leaflet-marker-icon .pin.stay').nth(1).boundingBox())!;
    const b0 = await pinBox();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(150);
    const b1 = await pinBox();
    expect(b1.x).toBeGreaterThan(b0.x + 10);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
    const b2 = await pinBox();
    expect(Math.abs(b2.x - b0.x)).toBeLessThan(2);
    await expect(page.getByTestId('stay-announce')).toContainText(/cancelled/);

    // persistence: sessionStorage only, same after a reload
    await page.waitForTimeout(600);
    await page.reload();
    await expect(page.locator('#panel h1')).toHaveText('Shape the trip');
    await expect(page.getByTestId('days')).toHaveText('4');
    await expect(page.getByTestId('stay-row')).toHaveCount(2);
    await expect(page.getByRole('switch', { name: /Meal breaks/ })).toHaveAttribute('aria-checked', 'false');
    await expect(page.getByRole('button', { name: 'Packed' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('walk-out')).toHaveText('20');
    const stores = await page.evaluate(async () => ({
      ls: Object.keys(localStorage).filter((k) => k !== 'detour:theme'),
      dbs: (await indexedDB.databases()).length,
      cookies: document.cookie,
    }));
    expect(stores).toEqual({ ls: [], dbs: 0, cookies: '' });

    // route lines exist at once (fallback geometry); real road times may or may not arrive
    await expect.poll(() => page.evaluate(() => window.__detourMap?.planLines() ?? 0)).toBeGreaterThan(0);
    await expect(page.locator('.leaflet-overlay-pane path[stroke-dasharray]').first()).toBeAttached();
    const t0 = Date.now();
    const note = page.locator('#travel-note');
    let real = false;
    try {
      await expect(note).toContainText('real road times', { timeout: 75_000 });
      real = true;
    } catch {
      await expect(note).toContainText('estimated');
    }
    const took = Math.round((Date.now() - t0) / 1000);
    let realLegs = 0;
    if (real) {
      await page.waitForTimeout(2500);
      try {
        await expect.poll(() => page.evaluate(() => window.__detourMap?.realLegs() ?? 0), { timeout: 45_000 }).toBeGreaterThan(0);
      } catch {
        /* geometry endpoint may be unavailable even when the matrix worked */
      }
      realLegs = await page.evaluate(() => window.__detourMap?.realLegs() ?? 0);
    }
    console.log(`TRAVEL real=${real} afterSec=${took} realLegsOnMap=${realLegs}`);
    expect(await page.evaluate(() => window.__detourMap?.planLines() ?? 0)).toBeGreaterThan(0);
    await page.screenshot({ path: `${SHOTS}/setup-routes-1440.png` });

    // Plan placeholder lists the days
    await page.getByRole('button', { name: /See the day-by-day plan/ }).click();
    await expect(page.getByTestId('plan-day')).toHaveCount(4);
    await expect(page.getByTestId('plan-day').first().locator('.sr').first()).toBeVisible();
    await page.waitForTimeout(1200);
    await page.screenshot({ path: `${SHOTS}/plan-placeholder-1440.png` });
  });

  test('real road data (mocked public router) arrives: indicator flips, geometry swaps in without refit or gap', async ({ page }) => {
    test.setTimeout(120_000);
    const hav = (a: number[], b: number[]): number => {
      const r = Math.PI / 180;
      const x = Math.sin(((b[1]! - a[1]!) * r) / 2) ** 2 + Math.cos(a[1]! * r) * Math.cos(b[1]! * r) * Math.sin(((b[0]! - a[0]!) * r) / 2) ** 2;
      return 2 * 6371008.8 * Math.asin(Math.sqrt(x));
    };
    const pts = (url: string): number[][] =>
      url.split('/driving/')[1]!.split('?')[0]!.split(';').map((p) => p.split(',').map(Number));
    await page.route('https://routing.openstreetmap.de/**', async (route) => {
      const url = route.request().url();
      await new Promise((r) => setTimeout(r, url.includes('/table/') ? 2500 : 300));
      const foot = url.includes('routed-foot');
      const cors = { 'access-control-allow-origin': '*', 'content-type': 'application/json' };
      if (url.includes('/table/')) {
        const p = pts(url);
        const src = /sources=([\d;]+)/.exec(url)?.[1]?.split(';').map(Number) ?? p.map((_, i) => i);
        const rows = src.map((i) => p.map((q, j) => (i === j ? 0 : hav(p[i]!, q) * (foot ? 1.4 : 1.3))));
        return route.fulfill({
          headers: cors,
          body: JSON.stringify({ code: 'Ok', distances: rows, durations: rows.map((r) => r.map((m) => m / (foot ? 1.2 : 9))) }),
        });
      }
      const p = pts(url);
      const [a, b] = [p[0]!, p[1]!];
      const mid = [(a[0]! + b[0]!) / 2 + (b[1]! - a[1]!) * 0.05, (a[1]! + b[1]!) / 2 - (b[0]! - a[0]!) * 0.05];
      return route.fulfill({
        headers: cors,
        body: JSON.stringify({ code: 'Ok', routes: [{ duration: 600, distance: hav(a, b) * 1.3, geometry: { coordinates: [a, mid, b] }, legs: [] }] }),
      });
    });
    await openSetup(page);
    await expect(page.locator('#travel-note')).toContainText('estimated');
    await page.waitForTimeout(1500); // let the fit animation finish
    // sample dotted/solid route paths on every frame to catch a gap while geometry is swapped
    await page.evaluate(() => {
      const w = window as unknown as { __minLines: number };
      w.__minLines = 1e9;
      const count = (): number => document.querySelectorAll('.leaflet-overlay-pane path[stroke-dasharray="0.1 11"], .leaflet-overlay-pane path[stroke-width="3"]').length;
      const tick = (): void => {
        const n = count();
        if (n > 0) w.__minLines = Math.min(w.__minLines, n);
        requestAnimationFrame(tick);
      };
      tick();
    });
    const c0 = await page.evaluate(() => window.__detourMap!.center());
    const z0 = await page.evaluate(() => window.__detourMap!.zoom());
    const t0 = Date.now();
    await expect(page.locator('#travel-note')).toContainText('real road times', { timeout: 30_000 });
    console.log(`MOCK matrix arrived after ${Date.now() - t0} ms`);
    await expect.poll(() => page.evaluate(() => window.__detourMap!.realLegs()), { timeout: 30_000 }).toBeGreaterThan(0);
    await page.waitForTimeout(1500);
    const c1 = await page.evaluate(() => window.__detourMap!.center());
    expect(await page.evaluate(() => window.__detourMap!.zoom())).toBe(z0);
    expect(Math.abs(c1[0] - c0[0]) + Math.abs(c1[1] - c0[1])).toBeLessThan(1e-6);
    expect(await page.evaluate(() => (window as unknown as { __minLines: number }).__minLines)).toBeGreaterThan(0);
    await page.locator('#panel .pbody').evaluate((e) => (e.scrollTop = e.scrollHeight));
    await expect(page.locator('#live')).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/setup-real-routes-mock-1440.png` });
  });

  test('dark theme and small window screenshots', async ({ page }) => {
    await openSetup(page);
    await page.locator('.tbtn', { hasText: 'Dark mode' }).click();
    await expect(page.locator('body')).toHaveAttribute('data-theme', 'dark');
    await page.waitForTimeout(1800);
    await page.screenshot({ path: `${SHOTS}/setup-dark-1440.png` });
    await page.locator('.tbtn', { hasText: 'Light mode' }).click();
    await page.setViewportSize({ width: 900, height: 700 });
    await page.waitForTimeout(1200);
    await page.screenshot({ path: `${SHOTS}/setup-light-900.png` });
  });

  test('popup in a planning step moves a place between days; Stay here replaces the stay', async ({ page }) => {
    await openSetup(page);
    await page.getByRole('button', { name: /See the day-by-day plan/ }).click();
    await expect(page.getByTestId('plan-day').first()).toBeVisible();
    await page.waitForTimeout(1500);
    // the first numbered pin sits next to the stay marker: dispatch the click on the marker itself
    await page.locator('.leaflet-marker-icon:has(.pin.num)').first().dispatchEvent('click');
    const sel = page.locator('.leaflet-popup select[aria-label="Move to day"]');
    await expect(sel).toBeVisible();
    await sel.selectOption('-1');
    await expect(page.locator('.leaflet-popup select[aria-label="Move to day"]')).toHaveValue('-1');
    await page.locator('.leaflet-popup button', { hasText: 'Stay here' }).click();
    await expect(page.locator('.leaflet-popup button', { hasText: 'Stay here' })).toHaveAttribute('aria-pressed', 'true');
  });

  test('the prototype and the app side by side', async ({ page, browser }) => {
    test.setTimeout(120_000);
    await openSetup(page);
    await page.waitForTimeout(2500);
    await page.screenshot({ path: `${SHOTS}/cmp-app-setup-1440.png` });
    await page.locator('#panel .pbody').evaluate((e) => (e.scrollTop = e.scrollHeight));
    await page.screenshot({ path: `${SHOTS}/cmp-app-setup-bottom-1440.png`, clip: { x: 0, y: 60, width: 440, height: 840 } });
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const proto = await ctx.newPage();
    await proto.goto('file://' + path.resolve(process.cwd(), 'design/Trip Planner.html'));
    await proto.locator('#file').setInputFiles(FIXTURE);
    await proto.waitForTimeout(2500);
    const row = proto.locator('[data-act="country"]').filter({ hasText: /Türkiye|Turkey/ }).first();
    await row.click();
    await proto.locator('[data-act="go"][data-k="discover"], [data-act="go"][data-k="setup"]').first().click();
    if (await proto.locator('[data-act="go"][data-k="setup"]').count()) await proto.locator('[data-act="go"][data-k="setup"]').first().click();
    await proto.waitForTimeout(3000);
    await proto.screenshot({ path: `${SHOTS}/cmp-proto-setup-1440.png` });
    await proto.locator('#panel .pbody').evaluate((e) => (e.scrollTop = e.scrollHeight));
    await proto.screenshot({ path: `${SHOTS}/cmp-proto-setup-bottom-1440.png`, clip: { x: 0, y: 60, width: 440, height: 840 } });
    await ctx.close();
  });
});
