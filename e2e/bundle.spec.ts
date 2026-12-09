import { expect, test } from '@playwright/test';
import zlib from 'node:zlib';
import { cspViolations, watchPage } from './security';
import { openSynthPlan, QUIET, SYNTH } from './helpers';

// Run with E2E_PREVIEW=1 (the built site under the GitHub Pages sub-path).
const BASE = '/detour-trip-planner/';

/** Budget of the entry chunk (what the Import screen needs). Today ~304 kB raw / ~100 kB gzip; raise only on purpose. */
const ENTRY_MAX_RAW = 330_000;
const ENTRY_MAX_GZIP = 112_000;

test('the entry chunk stays small: Import needs neither the map, the planner nor the data providers', async ({ request }) => {
  const html = await (await request.get('./')).text();
  const src = /<script type="module"[^>]*src="([^"]+)"/.exec(html)?.[1];
  expect(src, 'entry script in index.html').toBeTruthy();
  const buf = await (await request.get(src!)).body();
  const gz = zlib.gzipSync(buf, { level: 9 }).length;
  console.log(`ENTRY raw=${buf.length} gzip=${gz}`);
  expect(buf.length).toBeLessThan(ENTRY_MAX_RAW);
  expect(gz).toBeLessThan(ENTRY_MAX_GZIP);
  const text = buf.toString('utf8');
  // markers of code that must live in lazy chunks: Leaflet, the Overpass / Wikipedia providers, the planner's optimiser
  for (const marker of ['leaflet-zoom-animated', 'overpass-api.de', 'wikidata.org', 'sparql']) expect(text, marker).not.toContain(marker);
  // the two fonts above the fold are preloaded from the HTML, under the sub-path
  expect(html).toMatch(new RegExp(`rel="preload"[^>]*href="${BASE}assets/instrument-serif-latin-400-normal-[^"]+\\.woff2"`));
});

test('Import loads little script; the next steps load their chunks from the sub-path with no CSP violation', async ({ page }) => {
  const seen = await watchPage(page);
  const js: Array<{ path: string; status: number }> = [];
  page.on('response', (r) => {
    if (/\.js(\?|$)/.test(r.url())) js.push({ path: new URL(r.url()).pathname, status: r.status() });
  });
  await page.goto(QUIET);
  await expect(page.locator('#dz')).toBeVisible();
  // before anything is chosen, no Leaflet / screen chunk is needed (idle prefetch may add them later, never before paint)
  const atImport = js.map((x) => x.path.split('/').pop()!);
  expect(atImport.filter((n) => /^(MapView|DiscoverScreen|PlanScreen|SetupScreen|BoardView)-/.test(n))).toEqual([]);
  await page.locator('#file').setInputFiles(SYNTH);
  await expect(page.locator('#panel .card')).toBeVisible({ timeout: 20_000 });
  await page.locator('.crow').first().click();
  await expect(page.locator('.leaflet-container')).toBeVisible();
  await page.locator('.steps button', { hasText: 'Trip setup' }).click();
  await expect(page.locator('#panel h1')).toHaveText('Shape the trip');
  await page.locator('.steps button', { hasText: 'Plan' }).click();
  await expect(page.getByTestId('plan-day').first()).toBeVisible();
  const names = js.map((x) => x.path.split('/').pop()!);
  for (const n of ['MapView', 'SetupScreen', 'PlanScreen', 'engineDefault']) expect(names.some((x) => x.startsWith(`${n}-`)), n).toBe(true);
  expect(js.every((x) => x.path.startsWith(`${BASE}assets/`) && x.status === 200)).toBe(true);
  expect(await cspViolations(page, seen)).toEqual([]);
});

test('a reload straight into the plan waits for the planner chunk and shows the plan', async ({ page }) => {
  await openSynthPlan(page);
  await page.reload();
  await expect(page.getByTestId('plan-day').first()).toBeVisible();
});
