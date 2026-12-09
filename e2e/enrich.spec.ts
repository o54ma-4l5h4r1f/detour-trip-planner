import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import { mockApis, takeout } from './mocks';

const SHOTS = 'e2e/screenshots';
fs.mkdirSync(SHOTS, { recursive: true });

// these specs exercise the background lookups (on by default), mocked at the network level
test.use({ viewport: { width: 1440, height: 900 } });

const status = (page: Page) => page.getByTestId('enrich-status');
const row = (page: Page, name: string) => page.locator('.prow', { hasText: name });
const turkey = (page: Page) => page.locator('.crow').filter({ hasText: /Türkiye|Turkey/ }).first();
const chip = (page: Page, label: string) => page.locator('.chips[aria-label="Type"] .chip', { hasText: new RegExp(`^\\s*${label}`) });

async function open(page: Page): Promise<void> {
  await page.goto('./');
  await page.locator('#file').setInputFiles(takeout());
  await expect(page.locator('#panel .card')).toBeVisible({ timeout: 20_000 });
  // lookups wait for the user's OK on the one-time notice
  await page.getByTestId('lookups-notice').getByRole('button', { name: 'OK' }).click();
  await expect(page.getByTestId('lookups-notice')).toHaveCount(0);
}

test('lookups run in the background: progress, real types, located-by-name popup, manual type kept, reload resumes', async ({ page }) => {
  test.setTimeout(120_000);
  const m = await mockApis(page, { delayMs: 500 });
  m.failFirst(2); // the first two Overpass answers fail, then the mirrors recover
  m.hold();
  await open(page);

  // name-only places are looked up only when asked for ("Find these on the map"); nothing blocks
  await expect(page.locator('.note', { hasText: 'saved by name only' })).toBeVisible();
  await page.getByRole('button', { name: 'Find these on the map' }).click();
  await expect(page.locator('.note', { hasText: 'Found 1 of 2 by name' })).toBeVisible({ timeout: 20_000 });
  await expect(row(page, 'Zeta Test Bazaar')).toContainText('found by name');

  // a manual type choice made before the lookups arrive
  await expect(chip(page, 'Other')).toBeVisible();
  await row(page, 'Epsilon Testcorner').click();
  await page.locator('.leaflet-popup select[aria-label="Type"]').selectOption('viewpoint');
  await expect(row(page, 'Epsilon Testcorner')).toContainText('Viewpoint');
  // close the popup with its own button (a click on the map would land on the Türkiye polygon and select the country)
  await page.locator('.leaflet-popup-close-button').click();
  await expect(page.locator('.leaflet-popup')).toHaveCount(0);

  // choose the country: details lookups start (held by the mock so the running state can be seen)
  await turkey(page).click();
  await expect(status(page).locator('.enrich-row')).toContainText('Looking up place details… 1 of 7', { timeout: 10_000 });
  await expect(status(page).locator('.bar')).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/enrich-running-light-1440.png` });
  const otherBefore = Number((await chip(page, 'Other').locator('span').innerText()).trim());
  m.release();

  await expect(status(page)).toContainText('Types and hours from OpenStreetMap for', { timeout: 60_000 });
  const done = await status(page).innerText();
  console.log('STATUS', done.replace(/\s+/g, ' '));
  // mapped places in scope: 6 saved + 1 located by name = 7; confident OSM matches: Alpha, Beta, Delta, Epsilon, Faraway, Zeta
  expect(done).toMatch(/for 6 of 7 places · opening hours known for 4/);
  await page.screenshot({ path: `${SHOTS}/enrich-done-light-1440.png` });
  expect(m.overpass.failed).toBe(2);
  expect(m.overpass.ok).toBeGreaterThan(0);

  // a guessed "Other" became a real type, in the list and in the chips
  await expect(row(page, 'Alpha Test Lokantası')).toContainText('Food');
  await expect(row(page, 'Delta Testspot')).toContainText('Food');
  await expect(chip(page, 'Food')).toBeVisible();
  const otherAfter = Number((await chip(page, 'Other').locator('span').innerText()).trim());
  expect(otherAfter).toBeLessThan(otherBefore);
  // low-confidence match: the guess stays
  await expect(row(page, 'Gamma Teststop')).toContainText('Other');
  // manual choice survived
  await expect(row(page, 'Epsilon Testcorner')).toContainText('Viewpoint');
  // the renamed city chip ("Area 1" -> "Farville") stayed selected
  await expect(page.locator('.chips .chip', { hasText: 'Farville' })).toHaveClass(/on/);
  await expect(page.locator('.chips .chip', { hasText: /Area/ })).toHaveCount(0);

  // located by name: popup with the check-it prompt, Maps link and undo
  await row(page, 'Zeta Test Bazaar').click();
  const pop = page.locator('.leaflet-popup');
  await expect(pop).toContainText('Located by name — check it’s the right place');
  await expect(pop.locator('a', { hasText: 'Google Maps' })).toHaveAttribute('href', 'https://www.google.com/maps?cid=555001');
  await page.waitForTimeout(900);
  await page.screenshot({ path: `${SHOTS}/enrich-located-popup-light-1440.png` });

  // reload: finished places are not looked up again (the HTTP caches are wiped to prove it)
  await page.evaluate(() => Object.keys(sessionStorage).filter((k) => k.startsWith('detour:osm:') || k.startsWith('detour:geo:')).forEach((k) => sessionStorage.removeItem(k)));
  const before = { op: m.overpass.requests, search: m.nominatimSearch.length, rev: m.nominatimReverse };
  await page.reload();
  await expect(status(page)).toContainText('Types and hours from OpenStreetMap for 6 of 7 places', { timeout: 15_000 });
  await page.waitForTimeout(3000);
  expect({ op: m.overpass.requests, search: m.nominatimSearch.length, rev: m.nominatimReverse }).toEqual(before);
  await expect(row(page, 'Delta Testspot')).toContainText('Food');

  // "Not right": back into the saved-by-name list
  await row(page, 'Zeta Test Bazaar').click();
  await page.locator('.leaflet-popup button', { hasText: 'Not right — remove from map' }).click();
  await expect(page.locator('.note', { hasText: 'saved by name only' })).toContainText('2 saved by name only');
  await expect(row(page, 'Zeta Test Bazaar')).toHaveCount(0);
  await page.waitForTimeout(2500); // it is not looked up again
  await expect(page.locator('.note', { hasText: 'saved by name only' })).toContainText('2 saved by name only');

  // dark
  await page.locator('.tbtn', { hasText: 'Dark mode' }).click();
  await page.screenshot({ path: `${SHOTS}/enrich-done-dark-1440.png` });
});

test('a manually edited plan keeps its order when hours arrive, but shows the new warning', async ({ page }) => {
  test.setTimeout(120_000);
  const m = await mockApis(page, {});
  m.hold();
  await open(page);
  await turkey(page).click();
  await page.locator('.steps button', { hasText: 'Trip setup' }).click();
  await expect(page.locator('#panel h1')).toHaveText('Shape the trip');
  await page.locator('.steps button', { hasText: 'Plan' }).click();
  await expect(page.getByTestId('plan-day').first()).toBeVisible();
  // open the first day that has at least two stops (the planner may leave a far-away or lone place on a day of its own)
  const stops = page.getByTestId('stop');
  const tabs = page.locator('.tabs .tab', { hasText: /^Day \d/ });
  let opened = false;
  for (let i = 0; i < (await tabs.count()) && !opened; i++) {
    await tabs.nth(i).click();
    await expect(stops.first()).toBeVisible();
    opened = (await stops.count()) >= 2;
  }
  expect(opened).toBe(true);
  const names = async (): Promise<string[]> => (await page.getByTestId('stop').locator('.pn').allInnerTexts()).map((s) => s.trim());
  const first = (await names())[0]!;
  await page.getByRole('button', { name: `Move ${first} down` }).click();
  await expect.poll(async () => (await names())[0]).not.toBe(first); // a manual edit
  const edited = await names();
  const noWarn = await page.locator('.tag.w').count();

  // hours arrive (the places are only open 03:00-03:30): the order stays, a warning appears
  m.release();
  await expect.poll(async () => page.locator('.tag.w', { hasText: 'Closed' }).count(), { timeout: 30_000 }).toBeGreaterThan(0);
  expect(await names()).toEqual(edited);
  expect(await page.locator('.tag.w').count()).toBeGreaterThan(noWarn);
});

test('Overpass down: Nominatim fallback still delivers types, and the status says so honestly', async ({ page }) => {
  test.setTimeout(150_000);
  const m = await mockApis(page, { overpassDown: true });
  await open(page);
  await turkey(page).click();
  // the fallback starts while the first Overpass batch is still retrying
  await expect(row(page, 'Alpha Test Lokantası')).toContainText('Food', { timeout: 90_000 });
  await expect(row(page, 'Gamma Teststop')).toContainText('Other'); // name mismatch: not accepted
  expect(m.nominatimDetail).toBeGreaterThan(0);
  await expect(status(page).locator('.enrich-row')).toContainText(/busy|Types found for/, { timeout: 90_000 });
  await page.screenshot({ path: `${SHOTS}/enrich-degraded-light-1440.png` });
});

// ───────────── real network (opt-in: E2E_REAL=1; private fixture, never committed) ─────────────
const FIXTURE = 'fixtures/Saved Places.json';
test('REAL network on the private fixture (no mocks, 120 s budget)', async ({ page }) => {
  test.skip(!process.env.E2E_REAL || !fs.existsSync(FIXTURE), 'set E2E_REAL=1 and provide fixtures/Saved Places.json');
  test.setTimeout(200_000);
  const net: Record<string, Record<string, number>> = {};
  const count = (host: string, k: string): void => {
    net[host] ??= {};
    net[host]![k] = (net[host]![k] ?? 0) + 1;
  };
  page.on('response', (r) => {
    const h = new URL(r.url()).host;
    if (/overpass|nominatim|mail\.ru|wik/.test(h)) count(h, String(r.status()));
  });
  page.on('requestfailed', (r) => {
    const h = new URL(r.url()).host;
    if (/overpass|nominatim|mail\.ru|wik/.test(h)) count(h, 'failed');
  });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));

  const t0 = Date.now();
  await page.goto('./');
  await page.locator('#file').setInputFiles(FIXTURE);
  await expect(page.locator('#panel .card')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('lookups-notice').getByRole('button', { name: 'OK' }).click();
  await turkey(page).click();
  const tSel = Date.now();
  const timeline: Array<[number, string]> = [];
  let finished = false;
  while (Date.now() - tSel < 120_000) {
    const txt = (await status(page).locator('.enrich-row').innerText().catch(() => '')).replace(/\s+/g, ' ');
    if (txt && timeline[timeline.length - 1]?.[1] !== txt) timeline.push([Math.round((Date.now() - tSel) / 1000), txt]);
    if (/^Types and hours|^No confident/.test(txt)) {
      finished = true;
      break;
    }
    await page.waitForTimeout(1000);
  }
  await page.screenshot({ path: `${SHOTS}/enrich-real-light-1440.png` });
  const state = await page.evaluate(() => JSON.parse(sessionStorage.getItem('detour:state:v1')!));
  const places = state.places as Array<{ id: string; countryCode?: string; hours?: unknown; category: string; categorySource: string; coordsSource: string; city?: string }>;
  const enrich = state.enrich as Record<string, { details?: string; city?: string; resolved?: string }>;
  const scope = places.filter((p) => p.countryCode === 'TR');
  const tally = (f: (p: (typeof places)[number]) => boolean): number => scope.filter(f).length;
  const report = {
    finishedWithin120s: finished,
    secondsToFinish: Math.round((Date.now() - tSel) / 1000),
    importToSelectionSeconds: Math.round((tSel - t0) / 1000),
    scopePlaces: scope.length,
    detailsDone: tally((p) => enrich[p.id]?.details === 'done'),
    detailsNone: tally((p) => enrich[p.id]?.details === 'none'),
    detailsErrorOrPending: tally((p) => ['error', 'pending'].includes(enrich[p.id]?.details ?? '')),
    detailsNotStarted: tally((p) => !enrich[p.id]?.details),
    withHours: tally((p) => Array.isArray(p.hours)),
    typedByProvider: tally((p) => p.categorySource === 'provider'),
    stillOther: tally((p) => p.category === 'other'),
    nameOnlyTotal: places.filter((p) => p.coordsSource === 'lookup').length + (state.unresolved as unknown[]).length,
    nameOnlyLocated: places.filter((p) => p.coordsSource === 'lookup').length,
    nameOnlyStatus: Object.fromEntries(Object.entries(enrich).filter(([, e]) => e.resolved).map(([, e]) => e.resolved!).reduce((m, s) => m.set(s, (m.get(s) ?? 0) + 1), new Map<string, number>())),
    cityLookupsDone: Object.values(enrich).filter((e) => e.city === 'done').length,
    network: net,
    pageErrors: errors.filter((e) => !/getCenter/.test(e)).slice(0, 5),
    timeline: timeline.slice(-12),
  };
  console.log('REAL_REPORT ' + JSON.stringify(report));
  fs.writeFileSync(`${SHOTS}/enrich-real-report.json`, JSON.stringify(report, null, 2));
  // tolerant: the public services may be down; the app must still be usable and have attempted the work
  await expect(page.locator('#panel .card')).toBeVisible();
  expect(report.scopePlaces).toBeGreaterThan(0);
});
