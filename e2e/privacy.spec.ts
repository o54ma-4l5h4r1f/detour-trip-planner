import { expect, test, type Page } from '@playwright/test';
import { cspViolations, watchPage } from './security';

// Invented places in two countries. TR is selected; the Greek names below must never reach any lookup service.
const OFFSCOPE = 'Offscope Zzyzx Taverna';
const OFFSCOPE_NAME_ONLY = 'Offscope Qwerty Bakery';
const ONSCOPE_NAME_ONLY = 'Inscope Name Only Bazaar';
const feat = (name: string, cc: string, lng: number, lat: number, cid: number) => ({
  type: 'Feature',
  geometry: { type: 'Point', coordinates: [lng, lat] },
  properties: { date: '2025-01-01T00:00:00Z', google_maps_url: `http://maps.google.com/?cid=${cid}`, location: { name, address: `1 Test Rd, ${cc}`, country_code: cc } },
});
const FILE = {
  name: 'Saved Places.json',
  mimeType: 'application/json',
  buffer: Buffer.from(
    JSON.stringify({
      type: 'FeatureCollection',
      features: [
        feat('Alpha Inscope Cafe', 'TR', 28.97, 41.01, 1),
        feat('Beta Inscope Museum', 'TR', 28.975, 41.014, 2),
        feat('Gamma Inscope Shop', 'TR', 28.98, 41.017, 3),
        feat(OFFSCOPE, 'GR', 23.73, 37.98, 4),
        feat('Offscope Other Museum', 'GR', 23.74, 37.97, 5),
        feat(ONSCOPE_NAME_ONLY, 'TR', 0, 0, 6),
        feat(OFFSCOPE_NAME_ONLY, 'GR', 0, 0, 7),
      ],
    }),
  ),
};

const LOOKUP_HOSTS = /nominatim\.openstreetmap\.org|overpass|wikidata\.org|wikipedia\.org|wikimedia\.org/;

interface Seen {
  hosts: Set<string>;
  lookups: string[]; // url + body of every lookup request
}

async function record(page: Page): Promise<Seen> {
  const seen: Seen = { hosts: new Set(), lookups: [] };
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
  await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, (r) => {
    const req = r.request();
    const u = new URL(req.url());
    seen.hosts.add(u.host);
    if (LOOKUP_HOSTS.test(u.host)) seen.lookups.push(decodeURIComponent(`${req.url()} ${req.postData() ?? ''}`.replace(/\+/g, ' ')));
    if (req.resourceType() === 'image') return r.fulfill({ status: 200, contentType: 'image/png', body: PNG });
    // lookups answer "nothing found" (valid JSON for every service); everything else is refused
    if (LOOKUP_HOSTS.test(u.host)) return r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: /interpreter/.test(u.pathname) ? '{"version":0.6,"elements":[]}' : '[]' });
    return r.abort();
  });
  return seen;
}

const selectTurkey = async (page: Page): Promise<void> => {
  await page.locator('.crow').filter({ hasText: /Türkiye|Turkey/ }).first().click();
  await expect(page.locator('.crow.on')).toHaveCount(1);
};

test.describe('privacy: what is sent', () => {
  test.setTimeout(120_000);

  test('lookups OFF: no lookup host is contacted through a full flow; the switch is a real switch', async ({ page }) => {
    const csp = await watchPage(page);
    const seen = await record(page);
    await page.goto('./');
    await page.locator('#file').setInputFiles(FILE);
    await expect(page.locator('#panel .card')).toBeVisible({ timeout: 20_000 });
    // the one-time notice, then "Turn off"
    const notice = page.getByTestId('lookups-notice');
    await expect(notice).toContainText('sends the names and coordinates of the places you select');
    await notice.getByRole('button', { name: 'Turn off' }).click();
    await expect(notice).toHaveCount(0);
    await page.getByRole('button', { name: /^Trip/ }).click();
    const sw = page.getByRole('switch', { name: 'Look up place details online' });
    await expect(sw).toHaveAttribute('aria-checked', 'false');
    // keyboard: the menu items come first ("Start over" is last), then the switch, then the privacy link; Esc returns to the trigger
    await page.keyboard.press('End');
    await expect(page.getByRole('menuitem', { name: 'Start over' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(sw).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'What is sent?' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: /^Trip/ })).toBeFocused();
    await expect(sw).toHaveCount(0);

    await selectTurkey(page);
    await expect(page.getByRole('button', { name: 'Find these on the map' })).toBeDisabled();
    await page.waitForTimeout(2500);
    await page.locator('.steps button', { hasText: 'Trip setup' }).click();
    await expect(page.locator('#panel h1')).toHaveText('Shape the trip');
    await page.locator('.steps button', { hasText: 'Plan' }).click();
    await expect(page.getByTestId('plan-day').first()).toBeVisible();
    await page.getByRole('button', { name: /^Board/ }).click();
    await expect(page.getByTestId('board-col').first()).toBeVisible();
    await page.waitForTimeout(1500);

    expect([...seen.hosts].filter((h) => LOOKUP_HOSTS.test(h))).toEqual([]);
    expect(seen.lookups).toEqual([]);
    expect(await cspViolations(page, csp)).toEqual([]);
  });

  test('?enrich=off forces the switch off and cannot be turned on', async ({ page }) => {
    const seen = await record(page);
    await page.goto('./?enrich=off');
    await page.locator('#file').setInputFiles(FILE);
    await expect(page.locator('#panel .card')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('lookups-notice')).toHaveCount(0);
    await page.getByRole('button', { name: /^Trip/ }).click();
    const sw = page.getByRole('switch', { name: 'Look up place details online' });
    await expect(sw).toBeDisabled();
    await expect(sw).toHaveAttribute('aria-checked', 'false');
    await page.keyboard.press('Escape');
    await selectTurkey(page);
    await page.waitForTimeout(2000);
    expect(seen.lookups).toEqual([]);
  });

  test('lookups ON: nothing before a country is selected; afterwards only the selected scope; name-only only on request', async ({ page }) => {
    const seen = await record(page);
    await page.goto('./');
    await page.locator('#file').setInputFiles(FILE);
    await expect(page.locator('#panel .card')).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(3000);
    expect(seen.lookups).toEqual([]); // no country selected: no request at all
    await page.getByTestId('lookups-notice').getByRole('button', { name: 'OK' }).click();
    await page.waitForTimeout(1500);
    expect(seen.lookups).toEqual([]);

    await selectTurkey(page);
    await expect.poll(() => seen.lookups.length, { timeout: 30_000 }).toBeGreaterThan(0);
    await page.waitForTimeout(4000);
    const all = seen.lookups.join('\n');
    // coordinates of Greek places (37.97-37.98 / 23.73-23.74) and every Greek or name-only name stay out
    expect(all).not.toMatch(/37\.9[78]/);
    expect(all).not.toMatch(/23\.7[34]/);
    for (const n of [OFFSCOPE, 'Offscope', OFFSCOPE_NAME_ONLY, ONSCOPE_NAME_ONLY, 'Zzyzx']) expect(all).not.toContain(n);
    // Istanbul coordinates are what was asked about
    expect(all).toMatch(/41\.0[01]/);

    // name-only places: not searched until the user asks, then only the one asked for. (A mapped place of the selected
    // scope that Wikipedia / Wikidata did not recognise may be name-searched in a small box around it: that is part of its lookup.)
    const isSearch = (l: string): boolean => /nominatim\.openstreetmap\.org\/search/.test(l);
    expect(seen.lookups.filter(isSearch).join('\n')).not.toContain(ONSCOPE_NAME_ONLY);
    await page.getByRole('button', { name: 'Show', exact: true }).click();
    await page.locator('.orphans li', { hasText: ONSCOPE_NAME_ONLY }).getByRole('button', { name: 'Find on map' }).click();
    await expect.poll(() => seen.lookups.filter((l) => isSearch(l) && l.includes(ONSCOPE_NAME_ONLY)).length, { timeout: 20_000 }).toBeGreaterThan(0);
    const searches = seen.lookups.filter((l) => /nominatim\.openstreetmap\.org\/search/.test(l)).join('\n');
    expect(searches).toContain(ONSCOPE_NAME_ONLY);
    expect(searches).not.toContain(OFFSCOPE_NAME_ONLY);
    expect(seen.lookups.join('\n')).not.toContain(OFFSCOPE);
  });

  const toBoard = async (page: Page): Promise<void> => {
    await page.locator('.steps button', { hasText: 'Trip setup' }).click();
    await expect(page.locator('#panel h1')).toHaveText('Shape the trip');
    await page.locator('.steps button', { hasText: 'Plan' }).click();
    await expect(page.getByTestId('plan-day').first()).toBeVisible();
    await page.getByTestId('plan-day').first().click().catch(() => undefined);
    await page.getByRole('button', { name: /^Board/ }).click();
    await expect(page.getByTestId('board-col').first()).toBeVisible();
  };
  const lookupHosts = (s: Seen): string[] => [...s.hosts].filter((h) => LOOKUP_HOSTS.test(h));

  test('notice unanswered: no lookup of any kind through Setup, Plan, Day and Board; OK starts them for the selected scope only', async ({ page }) => {
    const seen = await record(page);
    await page.goto('./');
    await page.locator('#file').setInputFiles(FILE);
    await expect(page.locator('#panel .card')).toBeVisible({ timeout: 20_000 });
    await selectTurkey(page);
    await expect(page.getByTestId('lookups-notice')).toBeVisible();
    const status = page.getByTestId('enrich-status');
    await expect(status).toContainText('Place lookups need your OK');
    await expect(status.getByRole('button', { name: 'OK' })).toBeVisible();
    await expect(status.getByRole('button', { name: 'Turn off' })).toBeVisible();
    await expect(status.getByRole('link', { name: 'What is sent?' })).toBeVisible();
    await page.waitForTimeout(6000);
    await toBoard(page);
    await page.waitForTimeout(6000);
    expect(lookupHosts(seen)).toEqual([]);
    expect(seen.lookups).toEqual([]);
    await expect(page.locator('.ict.ph[data-photo="yes"]')).toHaveCount(0);

    // Setup has no notice of its own: the status line carries the choice, reachable by keyboard
    await page.locator('.steps button', { hasText: 'Trip setup' }).click();
    await expect(page.getByTestId('lookups-notice')).toHaveCount(0);
    const setupStatus = page.getByTestId('enrich-status');
    await expect(setupStatus).toContainText('Place lookups need your OK');
    await setupStatus.getByRole('button', { name: 'OK' }).focus();
    await expect(setupStatus.getByRole('button', { name: 'OK' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(setupStatus.getByRole('button', { name: 'Turn off' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(setupStatus.getByRole('link', { name: 'What is sent?' })).toBeFocused();
    expect(seen.lookups).toEqual([]);

    // OK (on Explore): lookups begin, only for the selected scope
    await page.locator('.steps button', { hasText: 'Explore' }).click();
    await page.getByTestId('lookups-notice').getByRole('button', { name: 'OK' }).click();
    await expect.poll(() => seen.lookups.length, { timeout: 30_000 }).toBeGreaterThan(0);
    await page.waitForTimeout(3000);
    const all = seen.lookups.join('\n');
    expect(all).not.toMatch(/37\.9[78]|23\.7[34]/);
    for (const n of [OFFSCOPE, 'Offscope', OFFSCOPE_NAME_ONLY, ONSCOPE_NAME_ONLY]) expect(all).not.toContain(n);
  });

  test('notice unanswered: "Find on map" sends only Nominatim name searches; the notice stays and nothing else starts', async ({ page }) => {
    const seen = await record(page);
    await page.goto('./');
    await page.locator('#file').setInputFiles(FILE);
    await expect(page.locator('#panel .card')).toBeVisible({ timeout: 20_000 });
    await selectTurkey(page);
    await expect(page.getByTestId('lookups-notice')).toBeVisible();
    await page.getByRole('button', { name: 'Show', exact: true }).click();
    await page.locator('.orphans li', { hasText: ONSCOPE_NAME_ONLY }).getByRole('button', { name: 'Find on map' }).click();
    await expect.poll(() => seen.lookups.filter((l) => /nominatim\.openstreetmap\.org\/search/.test(l)).length, { timeout: 20_000 }).toBeGreaterThan(0);
    await page.waitForTimeout(5000);
    expect(seen.lookups.every((l) => /nominatim\.openstreetmap\.org\/search/.test(l))).toBe(true);
    expect(seen.lookups.join('\n')).toContain(ONSCOPE_NAME_ONLY);
    expect(seen.lookups.join('\n')).not.toContain(OFFSCOPE_NAME_ONLY);
    expect([...seen.hosts].filter((h) => LOOKUP_HOSTS.test(h) && !/nominatim/.test(h))).toEqual([]);
    await expect(page.getByTestId('lookups-notice')).toBeVisible(); // still unanswered
    await expect(page.getByTestId('enrich-status')).toContainText('Place lookups need your OK');
  });

  test('switch OFF: "Find on map" stays disabled and says why', async ({ page }) => {
    const seen = await record(page);
    await page.goto('./');
    await page.locator('#file').setInputFiles(FILE);
    await expect(page.locator('#panel .card')).toBeVisible({ timeout: 20_000 });
    await page.getByTestId('lookups-notice').getByRole('button', { name: 'Turn off' }).click();
    await selectTurkey(page);
    await expect(page.getByTestId('resolve-off')).toContainText('Trip menu');
    await expect(page.getByRole('button', { name: 'Find these on the map' })).toBeDisabled();
    expect(seen.lookups).toEqual([]);
  });

  test('turning the switch off on the Board stops further lookups; thumbnails show placeholders', async ({ page }) => {
    const seen = await record(page);
    await page.goto('./');
    await page.locator('#file').setInputFiles(FILE);
    await expect(page.locator('#panel .card')).toBeVisible({ timeout: 20_000 });
    await selectTurkey(page);
    await page.getByTestId('lookups-notice').getByRole('button', { name: 'OK' }).click();
    await expect.poll(() => seen.lookups.length, { timeout: 30_000 }).toBeGreaterThan(0);
    await toBoard(page);
    await page.getByRole('button', { name: /^Trip/ }).click();
    await page.getByRole('switch', { name: 'Look up place details online' }).click();
    await page.keyboard.press('Escape');
    await page.waitForTimeout(500);
    const n = seen.lookups.length;
    await page.waitForTimeout(6000);
    expect(seen.lookups.length).toBe(n);
    await expect(page.locator('.ict.ph[data-photo="yes"]')).toHaveCount(0);
    expect(await page.locator('.ict.ph').count()).toBeGreaterThan(0);
  });

  test('?enrich=off: Board thumbnails are placeholders and nothing is requested', async ({ page }) => {
    const seen = await record(page);
    await page.goto('./?enrich=off');
    await page.locator('#file').setInputFiles(FILE);
    await expect(page.locator('#panel .card')).toBeVisible({ timeout: 20_000 });
    await selectTurkey(page);
    await toBoard(page);
    await page.waitForTimeout(5000);
    expect(lookupHosts(seen)).toEqual([]);
    await expect(page.locator('.ict.ph[data-photo="yes"]')).toHaveCount(0);
    expect(await page.locator('.ict.ph').count()).toBeGreaterThan(0);
  });

  test('Discover discloses what it sends', async ({ page }) => {
    await record(page);
    await page.goto('./?enrich=off');
    await page.locator('#file').setInputFiles(FILE);
    await expect(page.locator('#panel .card')).toBeVisible({ timeout: 20_000 });
    await selectTurkey(page);
    await page.locator('.steps button', { hasText: 'Discover' }).click();
    await expect(page.getByTestId('discover-disclosure')).toContainText('sends your stay’s coordinates');
  });

  test('Import screen wording', async ({ page }) => {
    await page.goto('./?enrich=off');
    await expect(page.locator('.imp')).toContainText('The file is read in your browser and never uploaded.');
    await expect(page.locator('.imp')).not.toContainText('never leaves your browser');
  });
});
