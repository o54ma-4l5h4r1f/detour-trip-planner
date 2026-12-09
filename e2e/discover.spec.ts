import { expect, test, type Page, type Route } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { FIXTURE, SYNTH, upload, QUIET } from './helpers';

const SHOTS = 'e2e/screenshots';
fs.mkdirSync(SHOTS, { recursive: true });

// 1x1 teal PNG: every Wikimedia image request is answered with it
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkaPj/HwAEOgJ4G5lPMgAAAABJRU5ErkJggg==', 'base64');

interface El {
  type: 'node' | 'way';
  id: number;
  /** metres east / north of the query centre */
  dx: number;
  dy: number;
  tags: Record<string, string>;
}

// All names are invented. Offsets are relative to wherever the stay is.
const ELEMENTS: El[] = [
  { type: 'way', id: 1001, dx: 500, dy: 300, tags: { name: 'Harbor Light Tower', tourism: 'attraction', man_made: 'tower', wikidata: 'Q9990001', wikipedia: 'en:Harbor Light Tower', 'name:en': 'Harbor Light Tower', 'name:de': 'Hafenturm', 'name:fr': 'Tour du Port' } },
  { type: 'node', id: 1002, dx: -800, dy: 400, tags: { name: 'Teststadt City Museum', tourism: 'museum', opening_hours: 'Mo-Su 09:00-17:00', website: 'https://museum.example.test/', wikidata: 'Q9990002', image: 'File:Teststadt Museum.jpg', 'name:en': 'Teststadt City Museum', 'name:de': 'Stadtmuseum Teststadt' } },
  { type: 'node', id: 1003, dx: 200, dy: -150, tags: { name: 'Corner Test Cafe', amenity: 'cafe', opening_hours: 'Mo-Su 08:00-23:00' } },
  { type: 'node', id: 1004, dx: -400, dy: -300, tags: { name: 'Lantern Kebab House', amenity: 'restaurant' } },
  { type: 'way', id: 1005, dx: 1500, dy: 1200, tags: { name: 'Quiet Test Park', leisure: 'park' } },
  { type: 'node', id: 1006, dx: 3200, dy: 1800, tags: { name: 'Far Hill Lookout', tourism: 'viewpoint' } },
  { type: 'node', id: 1007, dx: 4500, dy: 600, tags: { name: 'Distant Cove Beach', natural: 'beach' } },
  { type: 'node', id: 1008, dx: 7000, dy: -1000, tags: { name: 'Remote Falls Test', natural: 'waterfall' } },
];

const toLL = (lat: number, lng: number, e: El) => ({
  lat: lat + e.dy / 111_320,
  lon: lng + e.dx / (111_320 * Math.cos((lat * Math.PI) / 180)),
});

interface Net {
  /** Overpass nearby requests seen. */
  nearby: number;
  /** Overpass requests answered with HTTP 400 (the client does not retry those). */
  failNext: number;
  /** Queries matching this fail with HTTP 400 as long as it is set. */
  failMatch: RegExp | null;
  /** Delay (ms) for the next nearby response. */
  slowNext: number;
  /** Answer details lookups too. */
  elements: El[];
  /** How Wikipedia GeoSearch / Wikidata SPARQL / Nominatim keyword searches answer. Default: nothing found (Overpass-only world). */
  wikipedia: Mode;
  wikidata: Mode;
  nominatim: Mode;
  /** Overpass never answers (the request just hangs). */
  overpassHang: boolean;
  /** Extra invented cafés in Overpass' answer (enough of them make the everyday coverage "good"). */
  crowd: number;
  /** Requests seen per source. */
  seen: { wikipedia: number; wikidata: number; nominatim: number };
}
type Mode = 'none' | 'items' | 'fail';

// What the three public sources return around the query centre (invented places).
const WIKI_PAGES = [
  { title: 'Harbor Light Tower', description: 'Lighthouse tower in Teststadt', qid: 'Q9990001', dx: 500, dy: 300, thumb: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/4/4a/Harbor_Light_Tower.jpg/400px-Harbor_Light_Tower.jpg' },
  { title: 'Teststadt City Museum', description: 'Museum in Teststadt', qid: 'Q9990002', dx: -800, dy: 400, thumb: '' },
  { title: 'Test Song Contest 2004', description: 'Annual song contest', qid: 'Q9990009', dx: 100, dy: 100, thumb: '' },
];
const WD_ITEMS = [
  { qid: 'Q9990001', label: 'Harbor Light Tower', cls: 'Q12518', links: 40, dx: 500, dy: 300, img: 'Harbor Light Tower.jpg' },
  { qid: 'Q9990002', label: 'Teststadt City Museum', cls: 'Q33506', links: 25, dx: -800, dy: 400, img: '' },
  { qid: 'Q9990003', label: 'Old Test Quarter Mosque', cls: 'Q32815', links: 12, dx: 1200, dy: -500, img: 'Old Test Mosque.jpg' },
  { qid: 'Q9990009', label: 'Test Song Contest 2004', cls: 'Q1656682', links: 30, dx: 100, dy: 100, img: '' },
];
const NOM_HITS = [
  { name: 'Harborside Test Bistro', category: 'amenity', type: 'restaurant', dx: -300, dy: -200, osm_id: 5001 },
  { name: 'Quayside Test Cafe', category: 'amenity', type: 'cafe', dx: 150, dy: -250, osm_id: 5002, extratags: { opening_hours: 'Mo-Su 07:00-22:00' } },
];

async function mockNetwork(page: Page, net: Partial<Net> = {}): Promise<Net> {
  const st: Net = { nearby: 0, failNext: 0, failMatch: null, slowNext: 0, elements: ELEMENTS, wikipedia: 'none', wikidata: 'none', nominatim: 'none', overpassHang: false, crowd: 0, seen: { wikipedia: 0, wikidata: 0, nominatim: 0 }, ...net };
  const cors = { 'access-control-allow-origin': '*' };
  const at = (lat: number, lng: number, dx: number, dy: number) => ({ lat: lat + dy / 111_320, lng: lng + dx / (111_320 * Math.cos((lat * Math.PI) / 180)) });
  await page.route(/\/interpreter(\?|$)/, async (route: Route) => {
    const q = new URLSearchParams(route.request().postData() ?? '').get('data') ?? '';
    const m = /around:(\d+),([-\d.]+),([-\d.]+)/.exec(q);
    const radius = Number(m?.[1] ?? 0);
    const json = { 'content-type': 'application/json', 'access-control-allow-origin': '*' };
    if (!m || radius < 1000) return route.fulfill({ status: 200, headers: json, body: JSON.stringify({ elements: [] }) });
    st.nearby++;
    if (st.overpassHang) return new Promise<void>(() => undefined);
    if (st.failMatch?.test(q) || st.failNext > 0) {
      if (!st.failMatch?.test(q)) st.failNext--;
      return route.fulfill({ status: 400, headers: json, body: 'bad query' });
    }
    if (st.slowNext) {
      const ms = st.slowNext;
      st.slowNext = 0;
      await new Promise((r) => setTimeout(r, ms));
    }
    const lat = Number(m[2]);
    const lng = Number(m[3]);
    const els = st.elements.map((e) => {
      const { lat: la, lon } = toLL(lat, lng, e);
      return { type: e.type, id: e.id, ...(e.type === 'node' ? { lat: la, lon } : { center: { lat: la, lon } }), tags: e.tags };
    });
    for (let i = 0; i < st.crowd; i++) {
      const { lat: la, lon } = toLL(lat, lng, { type: 'node', id: 0, dx: (i % 6) * 70 - 175, dy: Math.floor(i / 6) * 70 - 175, tags: {} });
      els.push({ type: 'node', id: 7000 + i, lat: la, lon, tags: { name: `Crowd Cafe ${i}`, amenity: 'cafe' } } as never);
    }
    // the saved "Sample Museum" of the synthetic file, as OSM would list it
    els.push({ type: 'node', id: 1100, lat: 41.0201, lon: 28.98, tags: { name: 'Sample Museum', tourism: 'museum' } } as never);
    return route.fulfill({ status: 200, headers: json, body: JSON.stringify({ elements: els }) });
  });
  await page.route(/nominatim\.openstreetmap\.org/, (r) => {
    const u = new URL(r.request().url());
    if (!u.pathname.endsWith('/search') || !u.searchParams.has('viewbox')) return r.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: '{}' });
    st.seen.nominatim++;
    if (st.nominatim === 'fail') return r.fulfill({ status: 500, headers: cors, body: 'busy' });
    const [w, n, e, sth] = (u.searchParams.get('viewbox') ?? '0,0,0,0').split(',').map(Number) as [number, number, number, number];
    const lat = (n + sth) / 2;
    const lng = (w + e) / 2;
    const q = u.searchParams.get('q');
    const hits = st.nominatim === 'items' ? NOM_HITS.filter((h) => h.type === q) : [];
    return r.fulfill({
      status: 200,
      headers: cors,
      contentType: 'application/json',
      body: JSON.stringify(hits.map((h) => { const p = at(lat, lng, h.dx, h.dy); return { osm_type: 'node', osm_id: h.osm_id, lat: String(p.lat), lon: String(p.lng), category: h.category, type: h.type, name: h.name, importance: 0.0001, extratags: h.extratags ?? null }; })),
    });
  });
  await page.route(/query\.wikidata\.org\/sparql/, (r) => {
    st.seen.wikidata++;
    if (st.wikidata === 'fail') return r.fulfill({ status: 504, headers: cors, body: 'timeout' });
    const query = new URL(r.request().url()).searchParams.get('query') ?? '';
    const m = /Point\(([-\d.]+) ([-\d.]+)\)/.exec(query);
    const lng = Number(m?.[1] ?? 0);
    const lat = Number(m?.[2] ?? 0);
    const lo = Number(/\?links >= (\d+)/.exec(query)?.[1] ?? 0);
    const hi = Number(/\?links < (\d+)/.exec(query)?.[1] ?? 1e9);
    const items = st.wikidata === 'items' ? WD_ITEMS.filter((i) => i.links >= lo && i.links < hi) : [];
    const v = (value: string) => ({ value });
    const bindings = items.map((i) => {
      const p = at(lat, lng, i.dx, i.dy);
      return { item: v(`http://www.wikidata.org/entity/${i.qid}`), itemLabel: v(i.label), loc: v(`Point(${p.lng} ${p.lat})`), links: v(String(i.links)), cls: v(`http://www.wikidata.org/entity/${i.cls}`), ...(i.img ? { img: v(`http://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(i.img)}`) } : {}) };
    });
    return r.fulfill({ status: 200, headers: cors, contentType: 'application/sparql-results+json', body: JSON.stringify({ results: { bindings } }) });
  });
  await page.route(/en\.wikipedia\.org\/w\/api\.php/, (r) => {
    st.seen.wikipedia++;
    if (st.wikipedia === 'fail') return r.fulfill({ status: 503, headers: cors, body: 'down' });
    const [lat, lng] = (new URL(r.request().url()).searchParams.get('ggscoord') ?? '0|0').split('|').map(Number) as [number, number];
    const pages = st.wikipedia === 'items' ? WIKI_PAGES : [];
    return r.fulfill({
      status: 200,
      headers: cors,
      contentType: 'application/json',
      body: JSON.stringify({ query: { pages: pages.map((p) => { const c = at(lat, lng, p.dx, p.dy); return { title: p.title, description: p.description, coordinates: [{ lat: c.lat, lon: c.lng }], pageprops: { wikibase_item: p.qid }, ...(p.thumb ? { thumbnail: { source: p.thumb } } : {}) }; }) } }),
    });
  });
  await page.route(/wikidata\.org\/w\/api\.php/, (r) => {
    const u = new URL(r.request().url());
    const claims = u.searchParams.get('property') === 'P18' ? { P18: [{ mainsnak: { datavalue: { value: `${u.searchParams.get('entity')} one.jpg` } } }, { mainsnak: { datavalue: { value: `${u.searchParams.get('entity')} two.jpg` } } }] } : {};
    return r.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json', body: JSON.stringify({ claims }) });
  });
  await page.route(/wikipedia\.org\/api\/rest/, (r) => r.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*' }, body: '' }));
  await page.route(/(commons|upload|thumb)\.wikimedia\.org\/(wiki\/Special:FilePath|wikipedia)/, (r) => r.fulfill({ status: 200, contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: PNG }));
  return st;
}

const rows = (p: Page) => p.locator('#dres .rc:not(.sk)');
const rowNames = (p: Page) => rows(p).locator('.pn').allInnerTexts();
const row = (p: Page, name: string) => rows(p).filter({ has: p.locator('.pn', { hasText: name }) });
const pill = (p: Page, name: string) => p.locator(`.leaflet-marker-icon[title="${name}"]`);

async function toDiscover(page: Page): Promise<void> {
  await upload(page, SYNTH);
  await page.locator('.crow').filter({ hasText: /Türkiye|Turkey/ }).first().click();
  await page.locator('.steps button', { hasText: 'Discover' }).click();
  await expect(page.locator('#panel h1')).toHaveText('Find more to add');
}
/** Every category group has answered. */
const loaded = async (p: Page, timeout = 20_000): Promise<void> => {
  await expect(rows(p).first()).toBeVisible({ timeout });
  await expect(p.getByTestId('discover-loading')).toHaveCount(0, { timeout });
};
const toStep = (p: Page, s: string) => p.locator('.steps button', { hasText: s }).click();

async function setRange(page: Page, label: string | RegExp, value: number): Promise<void> {
  await page.getByRole('slider', { name: label }).evaluate((el, v) => {
    const i = el as HTMLInputElement;
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    set.call(i, String(v));
    i.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);
}

async function planState(page: Page): Promise<{ days: string[][]; later: string[] }> {
  await toStep(page, 'Plan');
  await page.getByTestId('plan-day').first().waitFor();
  const days = await page.getByTestId('plan-day').evaluateAll((els) =>
    els.map((d) => [...d.querySelectorAll('.sr')].map((r) => (r.querySelector(':scope > span')?.textContent ?? '').replace(/^★\s*/, '').trim())),
  );
  const later = (await page.getByTestId('leftover').locator('.sr > span:first-of-type').allInnerTexts()).map((s) => s.replace(/^★\s*/, '').trim());
  return { days, later };
}

test.describe('discover (mocked network)', () => {
  test.setTimeout(120_000);

  test('loading state with elapsed time, then results; screenshots', async ({ page }) => {
    const net = await mockNetwork(page, { slowNext: 3800 });
    await toDiscover(page);
    await expect(page.locator('#panel p').first()).toContainText(/^Around .+\. Click a place for details\.$/);
    const loading = page.getByTestId('discover-loading');
    await expect(loading).toContainText(/Searching .*OpenStreetMap…/);
    await expect(page.getByTestId('discover-skeleton')).toBeVisible();
    await expect(loading).toContainText(/· [2-9] s/, { timeout: 8000 });
    await page.screenshot({ path: `${SHOTS}/discover-loading-1440.png` });
    await expect(rows(page).first()).toBeVisible({ timeout: 15_000 });
    await expect(loading).toHaveCount(0);
    expect(net.nearby).toBe(1); // one Overpass query (bonus source) for every category
    // within 4 km (default), sorted by best match (popularity minus distance)
    const names = await rowNames(page);
    expect(names).toEqual(expect.arrayContaining(['Harbor Light Tower', 'Teststadt City Museum', 'Corner Test Cafe', 'Lantern Kebab House', 'Quiet Test Park', 'Far Hill Lookout']));
    expect(names).not.toContain('Distant Cove Beach');
    expect(names[0]).toBe('Harbor Light Tower');
    await expect(page.getByTestId('discover-count')).toHaveText(/^\d+ places?$/); // nothing is filtered out: a plain count
    // capability-driven UI: popularity instead of rating, no price / ratings count, truthful source note
    await expect(page.getByText('Popularity at least')).toBeVisible();
    await expect(page.getByText('Rating at least')).toHaveCount(0);
    await expect(page.getByText('Number of ratings')).toHaveCount(0);
    await expect(page.getByText('Price', { exact: true })).toHaveCount(0);
    await expect(page.locator('#pop-note')).toHaveText('Based on public notability (Wikipedia, Wikidata, tourism tags) — not a star rating');
    await expect(page.locator('.note', { hasText: 'Places from Wikipedia' })).toHaveText('Places from Wikipedia, Wikidata and OpenStreetMap. Photos from Wikimedia Commons.');
    // few cafés and restaurants came back: the amber note says so plainly, Retry on its own row under the text
    const thin = page.getByTestId('discover-missing');
    await expect(thin).toHaveText('Few cafés and restaurants found here — public map data may be incomplete.Retry');
    const tb = (await thin.locator('.dtxt').boundingBox())!;
    const rb = (await thin.getByRole('button', { name: 'Retry' }).boundingBox())!;
    expect(Math.abs(rb.x - tb.x)).toBeLessThan(2); // left-aligned with the text
    expect(rb.y).toBeGreaterThan(tb.y + tb.height - 2); // below it, not floating beside the last line
    await expect(page.getByTestId('discover-sources')).toHaveCount(0);
    await expect(page.getByText('Sample results')).toHaveCount(0);
    // row anatomy
    const tower = row(page, 'Harbor Light Tower');
    await expect(tower.locator('.ps').first()).toHaveText('Landmark · Viewpoint');
    await expect(tower.locator('.ps').nth(1)).toHaveText(/^(Walk|Drive) \d+ min · [\d.]+ (m|km) from your stay( · Wikipedia ↗)?$/);
    await expect(tower.locator('.add')).toHaveText('+ Add');
    await expect(row(page, 'Sample Museum').locator('.add')).toHaveText('Saved ✓');
    await expect(row(page, 'Lantern Kebab House').locator('.ps').first()).toHaveText('Food'); // no band: nothing but the type
    // map: ring, pills with category icon + notability dots, stay marker
    await expect(page.locator('.cand').first()).toBeVisible();
    await expect(pill(page, 'Harbor Light Tower').locator('.cand')).toHaveText('•••');
    await expect(page.locator('.pin.stay')).toHaveText('H');
    await expect(page.locator('.leaflet-overlay-pane path[stroke-dasharray]').first()).toBeAttached();
    await page.waitForTimeout(1200);
    await page.screenshot({ path: `${SHOTS}/discover-list-1440.png` });
  });

  test('filters: type, popularity, search, distance, helpers; kept after navigating away and back', async ({ page }) => {
    const net = await mockNetwork(page);
    await toDiscover(page);
    await loaded(page);
    const all = (await rowNames(page)).length;

    await page.getByRole('button', { name: 'Café' }).click();
    expect(await rowNames(page)).toEqual(['Corner Test Cafe']);
    await page.getByRole('button', { name: 'Café' }).click();
    await page.getByRole('button', { name: 'Culture' }).click();
    await page.getByRole('button', { name: 'Culture' }).click();
    expect((await rowNames(page)).length).toBe(all);

    await setRange(page, 'Popularity at least', 40);
    await expect(page.locator('[data-out=minPop]')).toHaveText('40');
    expect((await rowNames(page)).sort()).toEqual(['Harbor Light Tower', 'Teststadt City Museum']);
    await setRange(page, 'Popularity at least', 90);
    await expect(page.getByText(/^Nothing matches\. Loosen the popularity or distance\.$/)).toBeVisible();
    await setRange(page, 'Popularity at least', 0);

    await page.locator('#dq').fill('kebab');
    expect(await rowNames(page)).toEqual(['Lantern Kebab House']);
    await page.locator('#dq').fill('café'); // matches the type label
    expect(await rowNames(page)).toEqual(['Corner Test Cafe']);
    await page.locator('#dq').fill('');

    // distance within the same radius bucket: no new request; 5 km shows the beach
    await setRange(page, 'From your stay', 5);
    await expect(row(page, 'Distant Cove Beach')).toBeVisible();
    expect(net.nearby).toBe(1);

    await page.getByRole('button', { name: /More filters/ }).click();
    await expect(page.getByRole('button', { name: 'Open after 21:00' })).toHaveAttribute('title', /known hours only/);
    await page.getByRole('button', { name: 'Open after 21:00' }).click();
    expect(await rowNames(page)).toEqual(['Corner Test Cafe']); // the only place with known late hours
    await page.getByRole('button', { name: 'Open after 21:00' }).click();
    await page.getByRole('button', { name: 'Indoor · rainy day' }).click();
    expect((await rowNames(page)).sort()).toEqual(['Corner Test Cafe', 'Lantern Kebab House', 'Sample Museum', 'Teststadt City Museum']);
    await page.getByRole('button', { name: 'Indoor · rainy day' }).click();
    // sort: A-Z, popularity, nearest
    await expect(page.getByRole('button', { name: 'A–Z' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Rating', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'A–Z' }).click();
    const az = await rowNames(page);
    expect(az).toEqual([...az].sort((a, b) => a.localeCompare(b)));
    await page.getByRole('button', { name: 'Nearest' }).click();
    expect((await rowNames(page))[0]).toBe('Corner Test Cafe');

    // beyond the 10 km query limit the panel says so
    await setRange(page, 'From your stay', 12);
    await expect(page.getByText(/answers up to 10 km/)).toBeVisible();
    await expect.poll(() => net.nearby, { timeout: 15_000 }).toBe(2); // bucket 10: one more query
    await expect(row(page, 'Remote Falls Test')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('discover-loading')).toHaveCount(0, { timeout: 15_000 });

    // leave and come back: filters and results are kept, nothing is fetched again
    await page.getByRole('button', { name: 'Café' }).click();
    await page.locator('#dq').fill('cafe');
    await toStep(page, 'Explore');
    await toStep(page, 'Discover');
    await expect(page.locator('#dq')).toHaveValue('cafe');
    await expect(page.getByRole('button', { name: 'Café' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('[data-out=dist]')).toHaveText('12');
    expect(await rowNames(page)).toEqual(['Corner Test Cafe']);
    await expect(page.getByTestId('discover-loading')).toHaveCount(0);
    expect(net.nearby).toBe(2);
    // ... and a reload keeps the filters too
    await page.waitForTimeout(500);
    await page.reload();
    await expect(page.locator('#dq')).toHaveValue('cafe');
  });

  test('pill opens the sheet with photo and credit; focus, Escape; screenshots', async ({ page }) => {
    await mockNetwork(page);
    await toDiscover(page);
    await loaded(page);
    await page.waitForTimeout(1200);
    await pill(page, 'Harbor Light Tower').click({ force: true });
    const sheet = page.getByRole('dialog');
    await expect(sheet).toBeVisible();
    await expect(sheet).toHaveAttribute('aria-modal', 'false');
    await expect(sheet.getByRole('heading', { name: 'Harbor Light Tower' })).toBeVisible();
    await expect(sheet).toBeFocused();
    await expect(sheet.getByTestId('sheet-meta')).toContainText('Landmark');
    await expect(sheet.getByTestId('sheet-meta')).toContainText('Viewpoint');
    const hero = sheet.getByTestId('sheet-hero');
    await expect(hero).toHaveAttribute('data-photo', 'yes');
    await expect(hero.locator('img')).toHaveAttribute('src', /Special:FilePath\/Q9990001_one\.jpg\?width=800/);
    const credit = hero.getByRole('link', { name: 'Photo: Wikimedia Commons' });
    await expect(credit).toHaveAttribute('href', 'https://commons.wikimedia.org/wiki/File:Q9990001_one.jpg');
    await expect(sheet.locator('.gal img')).toHaveCount(1); // the second photo
    // facts
    await expect(sheet.locator('.lbl', { hasText: 'How it fits your trip' })).toBeVisible();
    await expect(sheet.locator('.fact', { hasText: 'From your stay' })).toContainText(/(Walk|Drive) \d+ min · /);
    await expect(sheet.locator('.fact', { hasText: 'Nearest saved place' })).toBeVisible();
    await expect(sheet.locator('.fact', { hasText: 'Closest to' })).toContainText(/Day \d+ route/);
    await expect(sheet.getByText('Popular times')).toHaveCount(0); // OSM has none
    await expect(sheet.locator('.tag', { hasText: 'Hours unknown' })).toBeVisible();
    await expect(sheet.locator('.tag', { hasText: /^Typical visit/ })).toBeVisible();
    await expect(sheet.getByRole('link', { name: 'Google Maps ↗' })).toHaveAttribute('href', /^https:\/\/www\.google\.com\/maps\/search\/\?api=1&query=41\.\d+,28\.\d+$/);
    await expect(sheet.getByRole('button', { name: '+ Add to trip' })).toBeVisible();
    // the map pan centres the pin between panel and sheet
    await page.waitForTimeout(900);
    const pb = (await page.locator('#panel').boundingBox())!;
    const sb = (await sheet.boundingBox())!;
    const pin = (await pill(page, 'Harbor Light Tower').boundingBox())!;
    const cx = pin.x + pin.width / 2;
    expect(Math.abs(cx - (pb.x + pb.width + sb.x) / 2)).toBeLessThan(40);
    await expect(pill(page, 'Harbor Light Tower').locator('.cand')).toHaveClass(/sel/);
    await page.screenshot({ path: `${SHOTS}/discover-sheet-light-1440.png` });
    await page.getByRole('button', { name: /^Dark mode/ }).click();
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${SHOTS}/discover-sheet-dark-1440.png` });
    await page.getByRole('button', { name: /^Light mode/ }).click();
    await page.setViewportSize({ width: 1000, height: 700 });
    await page.waitForTimeout(800);
    expect((await sheet.boundingBox())!.width).toBeLessThanOrEqual(301);
    await page.screenshot({ path: `${SHOTS}/discover-sheet-light-1000.png` });
    await page.setViewportSize({ width: 1440, height: 900 });

    // Escape closes and focus goes back to where it was
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    // the pill was redrawn while selected, so focus falls back to the place's row in the list
    await expect(row(page, 'Harbor Light Tower').locator('.pn')).toBeFocused();
    // keyboard: a row's name opens it, Esc returns focus there
    const name = row(page, 'Corner Test Cafe').locator('.pn');
    await name.focus();
    await page.keyboard.press('Enter');
    await expect(sheet.getByRole('heading', { name: 'Corner Test Cafe' })).toBeVisible();
    await expect(sheet.locator('.tag', { hasText: 'Open 08:00–23:00' })).toBeVisible();
    await expect(sheet.getByRole('button', { name: 'Weekly hours ↓' })).toBeVisible();
    await sheet.getByRole('button', { name: 'Weekly hours ↓' }).click();
    await expect(sheet.locator('.fact', { hasText: 'Monday' })).toContainText('08:00–23:00');
    await expect(sheet.locator('.ph.hero')).toHaveAttribute('data-photo', 'no'); // no photo: striped placeholder, nothing invented
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await expect(name).toBeFocused();
    // a saved dot opens the sheet of the saved place
    await page.locator('.leaflet-marker-icon:has(.pin.dot)').first().dispatchEvent('click');
    await expect(sheet.locator('.sel')).toBeVisible();
    await expect(sheet.locator('.sel option').last()).toHaveText('Not scheduled');
    await sheet.getByRole('button', { name: 'Close' }).click();
    await expect(sheet).toHaveCount(0);
  });

  test('add lands in Later and leaves the days alone; remove; hide added; reload keeps it', async ({ page }) => {
    await mockNetwork(page);
    await toDiscover(page);
    await loaded(page);
    const before = await planState(page);
    await toStep(page, 'Discover');
    await expect(rows(page).first()).toBeVisible();

    await row(page, 'Harbor Light Tower').locator('.add').click();
    await expect(row(page, 'Harbor Light Tower').locator('.add')).toHaveText('Added ✓');
    // the pill turns into a saved dot: no candidate pill for it any more
    await expect(pill(page, 'Harbor Light Tower').locator('.cand')).toHaveCount(0);
    const after = await planState(page);
    expect(after.days).toEqual(before.days);
    expect(after.later).toEqual([...before.later, 'Harbor Light Tower']);

    // reload keeps the added place
    await page.waitForTimeout(600);
    await page.reload();
    await expect(page.locator('.steps button.on, .steps button[aria-current]').first()).toBeVisible();
    await expect(page.getByTestId('leftover')).toContainText('Harbor Light Tower');

    // sheet of an added place: must-see, remove, schedule select
    await toStep(page, 'Discover');
    await expect(rows(page).first()).toBeVisible({ timeout: 15_000 });
    await expect(row(page, 'Harbor Light Tower').locator('.add')).toHaveText('Added ✓');
    await row(page, 'Harbor Light Tower').locator('.pn').click();
    const sheet = page.getByRole('dialog');
    await expect(sheet.getByRole('button', { name: '★ Must-see' })).toBeVisible();
    await expect(sheet.getByRole('button', { name: 'Remove from trip' })).toBeVisible();
    await expect(sheet.locator('select.sel')).toHaveValue('-1');
    await sheet.getByRole('button', { name: '★ Must-see' }).click();
    await expect(sheet.locator('.tag.x')).toHaveText('Must-see');
    await sheet.getByRole('button', { name: '★ Must-see' }).click();
    await sheet.locator('select.sel').selectOption('0');
    await expect(sheet.locator('select.sel')).toHaveValue('0');
    await sheet.locator('select.sel').selectOption('-1');

    // hide added
    await page.getByRole('button', { name: /More filters/ }).click();
    await page.getByRole('button', { name: 'Hide added' }).click();
    expect(await rowNames(page)).not.toContain('Harbor Light Tower');
    expect(await rowNames(page)).not.toContain('Sample Museum');
    await page.getByRole('button', { name: 'Hide added' }).click();

    // remove from the sheet
    await sheet.getByRole('button', { name: 'Remove from trip' }).click();
    await expect(row(page, 'Harbor Light Tower').locator('.add')).toHaveText('+ Add');
    await expect(sheet.getByRole('button', { name: '+ Add to trip' })).toBeVisible();
    // add from the sheet, remove from the row ("Added ✓" toggles)
    await sheet.getByRole('button', { name: '+ Add to trip' }).click();
    await expect(row(page, 'Harbor Light Tower').locator('.add')).toHaveText('Added ✓');
    await row(page, 'Harbor Light Tower').locator('.add').click();
    await expect(row(page, 'Harbor Light Tower').locator('.add')).toHaveText('+ Add');
    const end = await planState(page);
    expect(end.days).toEqual(before.days);
    expect(end.later).toEqual(before.later);
  });

  test('a place added under an active type filter stays in Later through setup changes; only Re-plan schedules it', async ({ page }) => {
    await mockNetwork(page);
    await upload(page, SYNTH);
    await page.locator('.crow').filter({ hasText: /Türkiye|Turkey/ }).first().click();
    await page.getByRole('group', { name: 'Type' }).getByRole('button', { name: /^Food/ }).click(); // Explore filter: food only
    await page.locator('.steps button', { hasText: 'Discover' }).click();
    await loaded(page);
    await row(page, 'Harbor Light Tower').locator('.add').click(); // an attraction: not 'food'
    await expect(row(page, 'Harbor Light Tower').locator('.add')).toHaveText('Added ✓');
    expect((await planState(page)).later).toContain('Harbor Light Tower');

    // setup changes and a trip through Explore keep it in Later (held)
    await toStep(page, 'Trip setup');
    await page.getByRole('button', { name: /^Packed/ }).click().catch(() => undefined);
    await toStep(page, 'Explore');
    await toStep(page, 'Plan');
    await expect(page.getByTestId('leftover')).toContainText('Harbor Light Tower');
    await page.waitForTimeout(700); // persistence is debounced
    const held = await page.evaluate(() => JSON.parse(sessionStorage.getItem('detour:state:v1')!).ui.hold as string[]);
    expect(held.length).toBe(1);

    // the explicit Re-plan releases the hold (it may then be scheduled)
    await page.getByRole('button', { name: 'Re-plan automatically' }).click();
    await page.waitForTimeout(600);
    const after = await page.evaluate(() => JSON.parse(sessionStorage.getItem('detour:state:v1')!).ui.hold as string[]);
    expect(after).toEqual([]);
  });

  test('the prototype and the app side by side', async ({ page, browser }) => {
    await mockNetwork(page);
    await toDiscover(page);
    await loaded(page);
    await row(page, 'Harbor Light Tower').locator('.pn').click();
    await page.waitForTimeout(1800);
    await page.screenshot({ path: `${SHOTS}/cmp-app-discover-1440.png` });
    await page.getByRole('dialog').locator('.pbody').evaluate((e) => (e.scrollTop = e.scrollHeight));
    await page.screenshot({ path: `${SHOTS}/cmp-app-sheet-bottom-1440.png`, clip: { x: 1040, y: 60, width: 400, height: 840 } });
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const proto = await ctx.newPage();
    // the prototype loads Leaflet / d3 / topojson from public CDNs (SRI-pinned, so they cannot be mocked): this half is a
    // screenshot-only comparison with no assertions, so when the CDNs are unreachable it is skipped, not allowed to hang
    let protoReady = true;
    try {
      await proto.goto('file://' + path.resolve(process.cwd(), 'design/Trip Planner.html'), { waitUntil: 'commit' });
      await proto.waitForFunction(() => 'L' in window && 'd3' in window && 'topojson' in window, undefined, { timeout: 20_000 });
    } catch {
      protoReady = false;
    }
    if (!protoReady) {
      test.info().annotations.push({ type: 'note', description: 'prototype CDNs unreachable: cmp-proto-* screenshots not refreshed' });
      await ctx.close();
      return;
    }
    await proto.locator('#file').setInputFiles(SYNTH);
    await proto.waitForTimeout(1500);
    await proto.locator('[data-act="country"]').filter({ hasText: /Türkiye|Turkey|TR/ }).first().click();
    await proto.locator('[data-act="go"][data-k="discover"]').first().click();
    await proto.locator('.rc').first().click();
    await proto.waitForTimeout(2500);
    await proto.screenshot({ path: `${SHOTS}/cmp-proto-discover-1440.png` });
    await proto.locator('#sheet .pbody').evaluate((e) => (e.scrollTop = e.scrollHeight));
    await proto.screenshot({ path: `${SHOTS}/cmp-proto-sheet-bottom-1440.png`, clip: { x: 1040, y: 60, width: 400, height: 840 } });
    await ctx.close();
  });

  test('first paint from Wikipedia while Overpass hangs forever: rows within seconds, a terminal state with the honest note, Retry', async ({ page }) => {
    const net = await mockNetwork(page, { wikipedia: 'items', wikidata: 'items', nominatim: 'items', overpassHang: true });
    const t0 = Date.now();
    await toDiscover(page);
    await expect(rows(page).first()).toBeVisible({ timeout: 8000 });
    const firstMs = Date.now() - t0;
    expect(firstMs).toBeLessThan(8000);
    // Wikipedia / Wikidata places are there while OpenStreetMap is still being asked
    await expect(page.getByTestId('discover-loading')).toContainText(/Found \d+ places? · still loading more…/);
    await expect(row(page, 'Harbor Light Tower')).toBeVisible();
    await expect(row(page, 'Teststadt City Museum')).toBeVisible();
    await expect(rows(page).filter({ hasText: 'Test Song Contest' })).toHaveCount(0); // an event, not a place
    await expect(row(page, 'Harbor Light Tower').getByRole('link', { name: 'Wikipedia ↗' })).toHaveAttribute('href', 'https://en.wikipedia.org/wiki/Harbor_Light_Tower');
    await expect(row(page, 'Harbor Light Tower').locator('.ph.th')).toHaveAttribute('data-photo', 'yes');
    await page.screenshot({ path: `${SHOTS}/discover-firstpaint-1440.png` });
    // never an endless spinner: Overpass is given up on after its budget; its silence is not an error
    await expect(page.getByTestId('discover-loading')).toHaveCount(0, { timeout: 45_000 });
    await expect(page.getByTestId('discover-skeleton')).toHaveCount(0);
    await expect(page.getByTestId('discover-error')).toHaveCount(0);
    expect(await rowNames(page)).toEqual(expect.arrayContaining(['Harbor Light Tower', 'Old Test Quarter Mosque', 'Quayside Test Cafe', 'Harborside Test Bistro']));
    // only two everyday places came back: the one amber note says exactly that (and nothing about Overpass / "busy")
    const miss = page.getByTestId('discover-missing');
    await expect(miss).toContainText('Few cafés and restaurants found here — public map data may be incomplete.');
    await expect(miss).not.toContainText(/busy|Overpass|did not answer/i);
    // one request per source for Wikipedia and Wikidata (two tiers), at most 8 keyword searches in this setup
    expect(net.seen.wikipedia).toBe(1);
    expect(net.seen.wikidata).toBe(2);
    expect(net.seen.nominatim).toBeLessThanOrEqual(8);
    await page.screenshot({ path: `${SHOTS}/discover-partial-1440.png` });
    // Retry asks again (Wikipedia and Wikidata answer from their cache); with enough everyday places the note turns into a quiet caption
    net.overpassHang = false;
    net.crowd = 30;
    const before = net.seen.wikidata;
    await miss.getByRole('button', { name: 'Retry' }).click();
    await expect(page.getByTestId('discover-sources')).toContainText('Sources: Wikipedia, Wikidata and OpenStreetMap', { timeout: 30_000 });
    await expect(miss).toHaveCount(0);
    expect(net.seen.wikidata).toBe(before);
    await page.screenshot({ path: `${SHOTS}/discover-caption-1440.png` });
  });

  test('every source failing: an error with Retry, then it works', async ({ page }) => {
    const net = await mockNetwork(page, { wikipedia: 'fail', wikidata: 'fail', nominatim: 'fail', failNext: 100 });
    await toDiscover(page);
    const err = page.getByTestId('discover-error');
    await expect(err).toContainText('Could not reach Wikipedia, Wikidata and OpenStreetMap right now. Try again', { timeout: 60_000 });
    await expect(page.getByTestId('discover-loading')).toHaveCount(0);
    await expect(rows(page)).toHaveCount(0);
    await page.screenshot({ path: `${SHOTS}/discover-error-1440.png` });
    net.failNext = 0;
    net.wikipedia = 'items';
    net.wikidata = 'items';
    net.nominatim = 'items';
    net.crowd = 30;
    await err.getByRole('button', { name: 'Retry' }).click();
    await expect(page.getByTestId('discover-loading')).toBeVisible();
    await expect(rows(page).first()).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('discover-error')).toHaveCount(0);
    await expect(page.getByTestId('discover-sources')).toContainText('Sources: Wikipedia, Wikidata and OpenStreetMap', { timeout: 30_000 });
  });

  test('Overpass (the bonus source) failing is invisible: no amber note, no error, no repeated attempts', async ({ page }) => {
    const net = await mockNetwork(page, { wikipedia: 'items', wikidata: 'items', nominatim: 'items', failNext: 100, crowd: 0 });
    await toDiscover(page);
    await expect(rows(page).first()).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('discover-loading')).toHaveCount(0, { timeout: 45_000 });
    expect(net.nearby).toBe(1); // one attempt, never hammered
    await expect(page.getByTestId('discover-error')).toHaveCount(0);
    const note = await page.locator('#dres .dnote').allInnerTexts();
    expect(note.join(' ')).not.toMatch(/Overpass|busy|did not answer/i);
    expect(await rowNames(page)).toContain('Harbor Light Tower');
  });

  test('the count says how many places the filters hide, with a Clear filters link', async ({ page }) => {
    await mockNetwork(page, { crowd: 30 });
    await toDiscover(page);
    await loaded(page);
    const count = page.getByTestId('discover-count');
    const total = Number(/^(\d+) places$/.exec(((await count.textContent()) ?? '').trim())?.[1]);
    expect(total).toBeGreaterThan(20);
    await page.getByRole('button', { name: 'Café' }).click();
    await expect(count).toHaveText(new RegExp(`^Showing \\d+ of ${total} places · filters on\\s*Clear filters$`));
    await count.getByRole('button', { name: 'Clear filters' }).click();
    await expect(count).toHaveText(`${total} places`);
    await expect(page.getByRole('button', { name: 'Café' })).toHaveAttribute('aria-pressed', 'false');
  });

  test('the list grows without jumping while sources are still loading; the first rows are usable at once', async ({ page }) => {
    await mockNetwork(page, { wikipedia: 'items', wikidata: 'items', nominatim: 'items', overpassHang: true });
    await toDiscover(page);
    await expect(rows(page).first()).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('discover-loading')).toContainText('still loading more…');
    // a row is usable while the rest loads: open its sheet
    await row(page, 'Harbor Light Tower').locator('.pn').click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
  });

  test('leaving Discover stops the sources: no more Nominatim searches after going back to the file step', async ({ page }) => {
    const net = await mockNetwork(page, { nominatim: 'items', overpassHang: true });
    await toDiscover(page);
    await expect.poll(() => net.seen.nominatim, { timeout: 10_000 }).toBeGreaterThan(0);
    await toStep(page, 'Setup');
    const at = net.seen.nominatim;
    await page.waitForTimeout(4000);
    expect(net.seen.nominatim).toBeLessThanOrEqual(at + 1); // at most the request already on its way
  });
});

// ───────────────────────── real network (tolerant) ─────────────────────────

test.describe('discover (real network)', () => {
  test.skip(!fs.existsSync(FIXTURE) || !process.env.DISCOVER_LIVE, 'set DISCOVER_LIVE=1 and provide fixtures/Saved Places.json');
  test.setTimeout(150_000);

  test('big-city stay, no mocks: report what happens', async ({ page }) => {
    const reqs: string[] = [];
    page.on('request', (r) => /interpreter|wikidata|wikipedia|wikimedia|nominatim/.test(r.url()) && reqs.push(new URL(r.url()).host));
    await page.goto(QUIET);
    await page.waitForURL(/#\/import/);
    await page.locator('#file').setInputFiles(FIXTURE);
    await expect(page.locator('#panel .card')).toBeVisible({ timeout: 20_000 });
    await page.locator('.crow').filter({ hasText: /Türkiye|Turkey/ }).first().click();
    const t0 = Date.now();
    await page.locator('.steps button', { hasText: 'Discover' }).click();
    const out: Record<string, unknown> = {};
    const terminal = page.locator('[data-testid=discover-sources],[data-testid=discover-missing],[data-testid=discover-error]');
    try {
      await Promise.race([rows(page).first().waitFor({ timeout: 60_000 }), page.getByTestId('discover-error').waitFor({ timeout: 60_000 })]);
      out.firstRowMs = Date.now() - t0;
      out.rowsAtFirst = await rows(page).count();
      await page.screenshot({ path: `${SHOTS}/discover-real-first-1440.png` });
      await terminal.first().waitFor({ timeout: 70_000 });
      out.terminalMs = Date.now() - t0;
      out.statusLine = (await terminal.first().innerText()).replace(/\s+/g, ' ');
      out.rows = await rows(page).count();
      out.label = await page.locator('#dres .lbl').first().innerText();
      await page.waitForTimeout(8000);
      out.thumbsWithPhoto = await page.locator('#dres .rc .ph.th[data-photo=yes]').count();
      out.pills = await page.locator('.cand').count();
      if (out.rows) {
        await rows(page).first().locator('.pn').click();
        await page.waitForTimeout(4000);
        out.sheetHeroPhoto = await page.getByTestId('sheet-hero').getAttribute('data-photo');
        await page.screenshot({ path: `${SHOTS}/discover-real-1440.png` });
      }
    } catch (e) {
      out.failure = String(e).slice(0, 200);
      await page.screenshot({ path: `${SHOTS}/discover-real-fail-1440.png` });
    }
    out.hosts = reqs.reduce<Record<string, number>>((a, h) => ((a[h] = (a[h] ?? 0) + 1), a), {});
    console.log('REAL-NETWORK RESULT', JSON.stringify(out));
  });
});
