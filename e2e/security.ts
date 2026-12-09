import { expect, type Page, type Route } from '@playwright/test';

/** Payloads for HTML/JS injection: they must only ever appear as text. */
export const P1 = '<img src=x onerror="window.__xss=1">';
export const P2 = '"><script>window.__xss=1</script>';
export const JS_URL = 'javascript:window.__xss=1';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');

/** Collects Content-Security-Policy violations (event + console) and fails the test on any dialog. */
export async function watchPage(page: Page): Promise<{ csp: string[] }> {
  const seen = { csp: [] as string[] };
  await page.addInitScript(() => {
    (window as unknown as { __csp: string[] }).__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => {
      (window as unknown as { __csp: string[] }).__csp.push(`${e.violatedDirective} ${e.blockedURI} ${e.sample}`);
    });
  });
  page.on('console', (m) => {
    if (/Content Security Policy|Refused to (apply|load|execute|connect|frame)/i.test(m.text())) seen.csp.push(m.text());
  });
  page.on('dialog', (d) => {
    seen.csp.push(`DIALOG ${d.message()}`);
    void d.dismiss();
  });
  return seen;
}

export async function cspViolations(page: Page, seen: { csp: string[] }): Promise<string[]> {
  const inPage = await page.evaluate(() => (window as unknown as { __csp?: string[] }).__csp ?? []).catch(() => []);
  return [...seen.csp, ...inPage];
}

/** Nothing from the payloads may have become an element, a script run or a javascript: link. */
export async function expectNoInjection(page: Page): Promise<void> {
  const r = await page.evaluate(() => ({
    xss: (window as unknown as { __xss?: unknown }).__xss,
    handlers: document.querySelectorAll('[onerror], [onload], [onclick], img[src="x"]').length,
    scripts: [...document.scripts].filter((s) => (s.textContent ?? '').includes('__xss')).length,
    jsLinks: [...document.querySelectorAll('[href], [src]')].filter((e) => /^\s*javascript:/i.test(e.getAttribute('href') ?? e.getAttribute('src') ?? '')).length,
  }));
  expect(r).toEqual({ xss: undefined, handlers: 0, scripts: 0, jsLinks: 0 });
}

/** A trip file (version 1) whose every text field is hostile. */
export function hostileTrip(): { name: string; mimeType: string; buffer: Buffer } {
  const mk = (i: number, name: string, cat: string, lat: number, lng: number, cc = 'TR', city = P1) => ({
    id: `p${i}`, name, coords: { lat, lng }, coordsSource: 'export', category: cat, categorySource: 'guess', source: 'import',
    address: i % 2 ? P1 : P2, countryCode: cc, city, region: i % 2 ? P2 : P1, cid: `${5550 + i}`, website: JS_URL, photos: [],
  });
  const places = [
    mk(0, P1, 'culture', 41.01, 28.97),
    mk(1, P2, 'food', 41.012, 28.974),
    mk(2, `${P1}${P2}`, 'cafe', 41.015, 28.978),
    mk(3, P2, 'viewpoint', 41.017, 28.98, 'TR', P2),
    mk(4, P1, 'nature', 41.019, 28.982),
    mk(5, P1, 'food', 31.95, 35.93, 'JO', P2),
  ];
  const trip = {
    version: 1, app: 'detour', exportedAt: '2030-01-01T00:00:00.000Z', places, unresolved: [],
    selection: { countries: { TR: true }, cities: { [`TR|${P1}`]: true, [`TR|${P2}`]: true }, cats: {} },
    stays: [
      { id: 'stay-1', name: P2, coords: { lat: 41.011, lng: 28.971 }, fromNight: 0 },
      { id: 'stay-2', name: P1, coords: { lat: 41.016, lng: 28.979 }, fromNight: 1 },
    ],
    settings: { days: 3, startDate: '2030-03-04', leaveTime: 540, backBy: 1230, walkLimitMin: 20, pace: 'balanced', mealBreaks: true, transportBudget: null, currency: 'USD', taxi: { base: 2, perKm: 1, perMin: 0.2, minimum: 4 } },
    assignments: [{ placeIds: ['p0', 'p1', 'p2'], locked: false }, { placeIds: ['p3'], locked: false }, { placeIds: [], locked: false }],
    leftover: ['p4'], dwellOverrides: {}, mustSee: ['p0'], categoryOverrides: {}, enrich: {}, stayCandidates: [], manualEdits: false, importStats: null,
  };
  return { name: 'trip.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(trip)) };
}

/**
 * Network for the security specs: tiles are blank images; Overpass answers with hostile OSM objects around each query
 * centre; every other third-party request is refused (and recorded in `blocked`).
 */
export async function hostileNetwork(page: Page): Promise<{ blocked: string[] }> {
  const out = { blocked: [] as string[] };
  await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, (r: Route) => {
    if (r.request().resourceType() === 'image') return r.fulfill({ status: 200, contentType: 'image/png', body: PNG });
    out.blocked.push(new URL(r.request().url()).host);
    return r.abort();
  });
  await page.route(/\/(api\/)?interpreter$/, (r) => {
    const q = decodeURIComponent((r.request().postData() ?? '').replace(/^data=/, '').replace(/\+/g, ' '));
    const c = /around:(\d+),(-?[\d.]+),(-?[\d.]+)/.exec(q);
    const lat = Number(c?.[2] ?? 41.01);
    const lon = Number(c?.[3] ?? 28.97);
    const tags = (name: string, extra: Record<string, string>): Record<string, string> => ({
      name, 'name:en': P2, 'addr:street': P2, 'addr:housenumber': P1, website: JS_URL, wikipedia: `en:${P1}`, wikidata: 'Q9990001',
      opening_hours: P1, cuisine: P1, image: `File:${P2}.jpg`, ...extra,
    });
    const els = [
      { type: 'node', id: 91, lat: lat + 0.002, lon: lon + 0.002, tags: tags(P1, { amenity: 'restaurant' }) },
      { type: 'node', id: 92, lat: lat - 0.002, lon: lon + 0.003, tags: tags(P2, { tourism: 'museum' }) },
      { type: 'node', id: 93, lat: lat + 0.003, lon: lon - 0.002, tags: tags(`${P2}${P1}`, { amenity: 'cafe' }) },
      { type: 'node', id: 94, lat: lat - 0.003, lon: lon - 0.003, tags: tags(P1, { tourism: 'viewpoint' }) },
    ];
    return r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ version: 0.6, elements: els }) });
  });
  return out;
}
