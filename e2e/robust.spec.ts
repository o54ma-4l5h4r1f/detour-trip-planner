import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import { FIXTURE, QUIET, isolateNetwork, openSynthPlan, synthTrip } from './helpers';

// 1x1 transparent PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

const errorsOf = (page: Page): string[] => {
  const errs: string[] = [];
  page.on('pageerror', (e) => errs.push(e.message));
  return errs;
};
const focusedIsBody = (page: Page): Promise<boolean> =>
  page.evaluate(() => !document.activeElement || document.activeElement === document.body);

test.describe('be back by after midnight', () => {
  test('00:30 is next day: the plan keeps its places and nothing is late', async ({ page }) => {
    await openSynthPlan(page, 14, 'setup');
    await expect(page.locator('#live')).not.toContainText(/^0 of/);
    const before = await page.locator('#live .big').innerText();
    await page.locator('#set-end').fill('00:30');
    await expect(page.getByTestId('backby-note')).toContainText('next day');
    await expect(page.getByTestId('backby-note')).toContainText('Earlier than leaving');
    await expect.poll(() => page.locator('#live .big').innerText()).not.toMatch(/^0 of/);
    // the longer day fits at least as many places
    const fit = (t: string): number => Number(/^(\d+) of/.exec(t)?.[1] ?? 0);
    expect(fit(await page.locator('#live .big').innerText())).toBeGreaterThanOrEqual(fit(before));
    // moving the leave time later keeps the window sane
    await page.locator('#set-start').fill('01:00');
    await expect(page.getByTestId('backby-note')).toContainText('next day');
    await expect(page.locator('#live .big')).not.toContainText(/^0 of/);
    // a window shorter than an hour is stretched, with a hint
    await page.locator('#set-start').fill('09:00');
    await page.locator('#set-end').fill('09:20');
    await expect(page.getByTestId('backby-note')).toContainText('at least 1 hour');
    await expect(page.locator('#set-end')).toHaveValue('10:00');
    await page.locator('#set-end').fill('00:30');
    await page.locator('.steps button', { hasText: 'Plan' }).click();
    await expect(page.getByTestId('plan-day').first()).toBeVisible();
    await expect(page.getByTestId('late-tag')).toHaveCount(0);
    const places = await page.locator('[data-testid=plan-day] .sr').count();
    expect(places).toBeGreaterThan(0);
  });
});

const TILE_HOSTS = ['tile.openstreetmap.de', 'tile.openstreetmap.fr', 'server.arcgisonline.com', 'tile.openstreetmap.org'];

test.describe('tile fallback', () => {
  test('all tile hosts blocked: no page errors, the plan map still fits the trip', async ({ page }) => {
    const errs = errorsOf(page);
    for (const h of TILE_HOSTS) await page.route(new RegExp(`^https://([a-z]\\.)?${h.replace(/\./g, '\\.')}/`), (r) => r.abort());
    await openSynthPlan(page, 14, 'plan');
    await expect(page.locator('.tile-note')).toHaveText(/Map background unavailable/, { timeout: 30_000 });
    await expect(page.locator('.tile-note')).toHaveCount(1);
    await expect.poll(() => page.evaluate(() => window.__detourMap?.zoom() ?? 0), { timeout: 10_000 }).toBeGreaterThan(6);
    await expect(page.locator('.leaflet-marker-icon .pin').first()).toBeVisible();
    expect(await page.evaluate(() => window.__detourMap?.planLines() ?? 0)).toBeGreaterThan(0);
    await expect(page.locator('.leaflet-control-attribution')).not.toContainText('OpenStreetMap');
    await page.waitForTimeout(1500);
    expect(errs).toEqual([]);
  });

  test('one failing source falls through to the next', async ({ page }) => {
    const errs = errorsOf(page);
    await page.route(/^https:\/\/tile\.openstreetmap\.de\//, (r) => r.abort());
    await page.route(/^https:\/\/([a-z]\.)?(tile\.openstreetmap\.fr|server\.arcgisonline\.com|tile\.openstreetmap\.org)\//, (r) =>
      r.fulfill({ status: 200, contentType: 'image/png', body: PNG }),
    );
    await openSynthPlan(page, 14, 'plan');
    await expect(page.locator('.leaflet-control-attribution')).toContainText('Humanitarian', { timeout: 20_000 });
    await expect(page.locator('.leaflet-control-attribution')).not.toContainText('Esri');
    await expect(page.locator('.tile-note')).toHaveCount(0);
    expect(errs).toEqual([]);
  });
});

test.describe('keyboard order and focus', () => {
  test('Explore: the panel comes before the map; 600 pins are not tab stops', async ({ page }) => {
    await page.goto('./?synthetic=600&enrich=off');
    await expect(page.locator('.crow').first()).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('.leaflet-marker-icon').first()).toBeVisible();
    // markers and country shapes are not focusable
    expect(await page.locator('#map .leaflet-marker-icon[tabindex="0"]').count()).toBe(0);
    expect(await page.locator('#map path[tabindex]').count()).toBe(0);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    let presses = 0;
    for (; presses < 40; presses++) {
      await page.keyboard.press('Tab');
      if (await page.evaluate(() => document.activeElement?.classList.contains('crow') ?? false)) break;
    }
    expect(presses + 1).toBeLessThan(12);
    const row = page.locator('.crow:focus');
    await expect(row).toHaveAttribute('aria-pressed', 'false');
    await page.keyboard.press('Enter');
    await expect(row).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Space');
    await expect(row).toHaveAttribute('aria-pressed', 'false');
    // the map is a single tab stop with an instruction, and the skip link reaches it
    await expect(page.locator('#map')).toHaveAttribute('aria-label', /choose places from the list/);
    await page.locator('a.skip').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#map')).toBeFocused();
  });

  test('keyboard-only happy path: import, country, setup days, plan, day move, board, Later, close', async ({ page }) => {
    // no real routing / weather answer may land in the middle of the key presses (see also the focus test below)
    await isolateNetwork(page);
    await page.goto(QUIET);
    await page.locator('#file').setInputFiles(synthTrip(14));
    await expect(page.locator('.crow').first()).toBeVisible({ timeout: 20_000 });
    const press = async (loc: ReturnType<Page['locator']>, key = 'Enter'): Promise<void> => {
      await loc.focus();
      await page.keyboard.press(key);
    };
    await press(page.locator('.crow').first());
    await expect(page.locator('.crow.on')).toHaveCount(1);
    await press(page.locator('.steps button', { hasText: 'Trip setup' }));
    await expect(page.locator('#panel h1')).toHaveText('Shape the trip');
    await press(page.getByRole('button', { name: 'More days' }));
    await expect(page.getByTestId('days')).toHaveText('4');
    await press(page.getByRole('button', { name: 'Fewer days' }), 'Space');
    await expect(page.getByTestId('days')).toHaveText('3');
    await press(page.locator('.steps button', { hasText: 'Plan' }));
    await expect(page.getByTestId('plan-day').first()).toBeVisible();
    await press(page.getByRole('button', { name: /^Open Day 1/ }));
    await expect(page.getByTestId('stop').first()).toBeVisible();
    const first = (await page.getByTestId('stop').first().locator('.pn').innerText()).trim();
    await press(page.getByRole('button', { name: /^Move .* down$/ }).first());
    await expect(page.getByTestId('stop').nth(1).locator('.pn')).toHaveText(first);
    await expect(page.getByRole('button', { name: `Move ${first} down` })).toBeFocused();
    await press(page.locator('.tabs .tab', { hasText: 'Board' }));
    await expect(page.getByTestId('board-card').first()).toBeVisible({ timeout: 20_000 });
    const card = page.getByTestId('board-card').first();
    const name = (await card.locator('.pn').innerText()).replace(/^★\s*/, '').trim();
    await card.locator('select[data-ctl=move]').focus();
    await page.keyboard.press('End'); // last option: Later
    await expect(page.getByTestId('board-later').getByTestId('board-card').filter({ hasText: name })).toHaveCount(1);
    await expect(page.getByTestId('board-later').locator('select[data-ctl=move]').last()).toBeFocused();
    await page.getByTestId('board-later').locator('.pn', { hasText: name }).focus();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('plan-day').first()).toBeVisible();
    await expect(page.locator('.tabs .tab', { hasText: 'Board' })).toBeFocused();
  });

  test('board Close button returns focus to the Board tab', async ({ page }) => {
    await openSynthPlan(page, 14, 'plan');
    await page.locator('.tabs .tab', { hasText: 'Board' }).click();
    await expect(page.locator('#board')).toBeVisible();
    await page.getByRole('button', { name: 'Close board' }).click();
    await expect(page.locator('.tabs .tab', { hasText: 'Board' })).toBeFocused();
  });

  test('moving a stop to another day keeps focus on a control (day detail and overview)', async ({ page }) => {
    await openSynthPlan(page, 14, 'plan');
    // overview: the moved row's Move select in its new place
    const sel = page.getByTestId('plan-day').first().locator('select[data-ctl=move]').first();
    const label = (await sel.getAttribute('aria-label')) ?? '';
    await sel.focus();
    await sel.selectOption({ label: 'Day 2' });
    await expect.poll(() => focusedIsBody(page)).toBe(false);
    await expect(page.getByTestId('plan-day').nth(1).locator(`select[aria-label="${label}"]`)).toBeFocused();
    // day detail
    await page.getByRole('button', { name: /^Open Day 1/ }).click();
    await expect(page.getByTestId('stop').first()).toBeVisible();
    const n = await page.getByTestId('stop').count();
    await page.getByTestId('stop').first().locator('select[data-ctl=move]').selectOption({ label: 'Day 2' });
    await expect(page.getByTestId('stop')).toHaveCount(n - 1);
    await expect.poll(() => focusedIsBody(page)).toBe(false);
    // moving the top stop up/down at the edge keeps focus too
    const top = page.getByTestId('stop').first();
    await top.getByRole('button', { name: /down$/ }).focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => focusedIsBody(page)).toBe(false);
    // removing a stay and the re-plan confirm
    await page.locator('.steps button', { hasText: 'Trip setup' }).click();
    await page.getByRole('button', { name: '+ Add a stay' }).click();
    await page.locator('#map').click({ position: { x: 1000, y: 500 } });
    await expect(page.getByTestId('stay-row')).toHaveCount(2);
    await page.getByRole('button', { name: /Remove stay 2/ }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('stay-row')).toHaveCount(1);
    await expect.poll(() => focusedIsBody(page)).toBe(false);
    await page.locator('.steps button', { hasText: 'Plan' }).click();
    await page.getByRole('button', { name: 'Re-plan automatically' }).focus();
    await page.keyboard.press('Enter');
    const confirm = page.getByTestId('replan-confirm');
    if (await confirm.isVisible()) {
      await confirm.getByRole('button', { name: 'Cancel' }).focus();
      await page.keyboard.press('Enter');
      await expect.poll(() => focusedIsBody(page)).toBe(false);
      await page.getByRole('button', { name: 'Re-plan automatically' }).focus();
      await page.keyboard.press('Enter');
      await confirm.getByRole('button', { name: 'Re-plan', exact: true }).focus();
      await page.keyboard.press('Enter');
      await expect.poll(() => focusedIsBody(page)).toBe(false);
    }
  });
});

test.describe('tab order on every step', () => {
  test('Setup and Plan: panel before the map, the map is the only tab stop inside it, list reaches the popup', async ({ page }) => {
    await openSynthPlan(page, 14, 'setup');
    const check = async (): Promise<void> => {
      const r = await page.evaluate(() => {
        const map = document.getElementById('map')!;
        const panel = document.getElementById('panel');
        const stops = [...map.querySelectorAll<HTMLElement>('[tabindex="0"]')].filter((e) => !e.closest('.leaflet-popup'));
        return {
          panelFirst: !!panel && !!(panel.compareDocumentPosition(map) & Node.DOCUMENT_POSITION_FOLLOWING),
          topFirst: !!(document.getElementById('top')!.compareDocumentPosition(map) & Node.DOCUMENT_POSITION_FOLLOWING),
          stops: stops.length,
          paths: map.querySelectorAll('path[tabindex]').length,
        };
      });
      expect(r).toEqual({ panelFirst: true, topFirst: true, stops: 0, paths: 0 });
    };
    await check();
    // a saved place can be made the stay from the keyboard, without the map
    const before = await page.getByTestId('stay-row').first().locator('.pn').innerText();
    const sel = page.locator('#stay-at-place');
    await sel.focus();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByTestId('stay-row').first().locator('.pn')).not.toHaveText(before);
    await page.locator('.steps button', { hasText: 'Plan' }).click();
    await expect(page.getByTestId('plan-day').first()).toBeVisible();
    await check();
    // Enter on a place opens its popup (type, must-see, stay here, move) and focus goes into it; Esc returns
    const row = page.getByTestId('stop-row').first();
    await row.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('.leaflet-popup select').first()).toBeFocused();
    await expect(page.locator('.leaflet-popup').getByRole('button', { name: 'Stay here' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.leaflet-popup')).toHaveCount(0);
    await expect(row).toBeFocused();
  });

  test('Explore list: Enter opens the popup with type, must-see and stay-here for keyboard users', async ({ page }) => {
    await page.goto(QUIET);
    await page.locator('#file').setInputFiles(synthTrip(6));
    await expect(page.locator('.prow').first()).toBeVisible({ timeout: 20_000 });
    const row = page.locator('.prow').first();
    await row.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('.leaflet-popup select').first()).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.locator('.leaflet-popup button').first()).toBeFocused();
    await page.keyboard.press('Enter'); // must-see
    await expect(page.locator('.leaflet-popup button[aria-pressed=true]').first()).toBeVisible();
  });
});

/**
 * Opt-in measurement against the real public routers (LIVE=1, needs fixtures/Saved Places.json):
 * how long until every leg of the plan is a real road time, and how many routing requests it took.
 */
const HAVE_FIXTURE = fs.existsSync(FIXTURE);
for (const blockOsrm of [true, false]) {
  test(`live routing, ${blockOsrm ? 'OSRM blocked (Valhalla fallback)' : 'OSRM allowed'}`, async ({ page }) => {
    test.skip(!process.env.LIVE || !HAVE_FIXTURE, 'set LIVE=1 and provide fixtures/Saved Places.json');
    test.setTimeout(420_000);
    const reqs = { osrm: 0, valhalla: 0, valhallaTables: 0, routeGeometry: 0 };
    page.on('request', (r) => {
      const u = r.url();
      if (u.startsWith('https://routing.openstreetmap.de/')) reqs.osrm++;
      if (u.startsWith('https://valhalla1.openstreetmap.de/')) {
        reqs.valhalla++;
        if (u.includes('/sources_to_targets')) reqs.valhallaTables++;
        else reqs.routeGeometry++;
      }
    });
    if (blockOsrm) await page.route('https://routing.openstreetmap.de/**', (r) => r.abort());
    await page.goto(QUIET);
    await page.locator('#file').setInputFiles(FIXTURE);
    await expect(page.locator('.crow').first()).toBeVisible({ timeout: 30_000 });
    await page.locator('.crow').filter({ hasText: /Türkiye|Turkey/ }).first().click();
    await page.locator('.steps button', { hasText: 'Trip setup' }).click();
    await expect(page.locator('#panel h1')).toHaveText('Shape the trip');
    const t0 = Date.now();
    // "real road times", or "partly estimated" when a leg is beyond what the router can time (e.g. > 145 km by car)
    await expect(page.locator('#travel-note')).toHaveText(/real road times|partly estimated/, { timeout: 400_000 });
    const sec = (Date.now() - t0) / 1000;
    const atReal = { ...reqs };
    const places = await page.locator('#live .big').innerText();
    // background refinement keeps going: wait until the routers have been quiet for 10 s
    let last = reqs.osrm + reqs.valhalla;
    let quiet = Date.now();
    while (Date.now() - quiet < 10_000 && Date.now() - t0 < 380_000) {
      await page.waitForTimeout(500);
      const now = reqs.osrm + reqs.valhalla;
      if (now !== last) [last, quiet] = [now, Date.now()];
    }
    const total = (quiet - t0) / 1000;
    const state = await page.locator('#travel-note').innerText();
    // eslint-disable-next-line no-console
    console.log(
      `[live routing] ${blockOsrm ? 'OSRM blocked' : 'OSRM allowed'}: ${places}; plan legs timed after ${sec.toFixed(1)} s ` +
        `(requests then: osrm=${atReal.osrm} tables=${atReal.valhallaTables} geometry=${atReal.routeGeometry}); background done after ${total.toFixed(1)} s, ` +
        `requests osrm=${reqs.osrm} valhalla=${reqs.valhalla} (travel-time tables ${reqs.valhallaTables}, route geometry ${reqs.routeGeometry}); indicator "${state}"`,
    );
  });
}
