import type { Page, Route } from '@playwright/test';
import { solidPng } from './mocks';

/** Invented places only. Response shapes follow Google's Places API (New) documentation. */
const PERIODS = [0, 1, 2, 3, 4, 5, 6].map((day) => ({ open: { day, hour: 9, minute: 0 }, close: { day, hour: 22, minute: 0 } }));
const gp = (id: string, name: string, lat: number, lng: number, extra: Record<string, unknown> = {}) => ({
  id,
  displayName: { text: name, languageCode: 'en' },
  formattedAddress: `1 Test Sk., Istanbul`,
  location: { latitude: lat, longitude: lng },
  types: ['cafe', 'food', 'point_of_interest'],
  primaryType: 'cafe',
  rating: 4.6,
  userRatingCount: 2310,
  priceLevel: 'PRICE_LEVEL_MODERATE',
  regularOpeningHours: { periods: PERIODS },
  photos: [{ name: `places/${id}/photos/AbCd${id}`, authorAttributions: [{ displayName: 'Jane Photographer', uri: 'https://maps.google.com/maps/contrib/1234' }] }],
  googleMapsUri: `https://maps.google.com/?cid=${id.length}`,
  ...extra,
});

/** Nearby (Discover) results, placed around the request centre. */
const nearby = (lat: number, lng: number) => [
  gp('ChIJnear1', 'Harbor Test Cafe', lat + 0.004, lng + 0.003),
  gp('ChIJnear2', 'Lantern Test Bistro', lat - 0.003, lng + 0.002, { types: ['restaurant', 'food'], primaryType: 'restaurant', rating: 4.3, userRatingCount: 480, priceLevel: 'PRICE_LEVEL_EXPENSIVE' }),
  gp('ChIJnear3', 'Quiet Test Museum', lat + 0.002, lng - 0.004, { types: ['museum', 'tourist_attraction'], primaryType: 'museum', rating: 3.4, userRatingCount: 90, priceLevel: undefined }),
];
/** Saved-place answers (text search by name). */
const SAVED: Record<string, ReturnType<typeof gp>> = {
  'Sample Museum': gp('ChIJsaved1', 'Sample Museum', 41.02, 28.98, { types: ['museum'], primaryType: 'museum', rating: 4.8, userRatingCount: 12000, priceLevel: undefined }),
  'Çiçek Test Lokantası Restaurant': gp('ChIJsaved2', 'Çiçek Test Lokantası Restaurant', 41.01, 28.97, { types: ['restaurant'], primaryType: 'restaurant', rating: 4.1, userRatingCount: 321 }),
};

export interface GoogleMock {
  /** Every request to a google host: [method, url, headers]. */
  requests: Array<{ method: string; url: string; auth: string | undefined; project: string | undefined }>;
  placesCalls(): number;
  gsiLoads(): number;
  /** Next Places answers fail with this (status, google error status, message). */
  fail: { status: number; code: string; message: string } | null;
  revoked(): Promise<string[]>;
}

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
};

const STUB = `
window.__gsiMode = window.__gsiMode || 'ok';
window.__revoked = [];
window.__tokens = 0;
window.google = { accounts: { oauth2: {
  initTokenClient: function (cfg) {
    window.__gsiCfg = { client_id: cfg.client_id, scope: cfg.scope };
    return { requestAccessToken: function () {
      setTimeout(function () {
        if (window.__gsiMode === 'closed') { cfg.error_callback && cfg.error_callback({ type: 'popup_closed' }); return; }
        window.__tokens++;
        cfg.callback({ access_token: 'ya29.stub-token-' + window.__tokens, expires_in: '3600', scope: cfg.scope, token_type: 'Bearer' });
      }, 10);
    } };
  },
  revoke: function (t, done) { window.__revoked.push(t); done && done({ successful: true }); }
} } };
`;

/** Stubs Google Identity Services and the Places API (New). Everything else keeps its own mocks. */
export async function mockGoogle(page: Page, opts: { fail?: GoogleMock['fail'] } = {}): Promise<GoogleMock> {
  const m: GoogleMock = {
    requests: [],
    placesCalls: () => m.requests.filter((r) => /places\.googleapis\.com/.test(r.url) && r.method !== 'OPTIONS').length,
    gsiLoads: () => m.requests.filter((r) => /accounts\.google\.com\/gsi\/client/.test(r.url)).length,
    fail: opts.fail ?? null,
    revoked: () => page.evaluate(() => (window as unknown as { __revoked?: string[] }).__revoked ?? []),
  };
  await page.route('https://accounts.google.com/**', async (r: Route) => {
    m.requests.push({ method: r.request().method(), url: r.request().url(), auth: undefined, project: undefined });
    return r.fulfill({ status: 200, contentType: 'text/javascript', body: STUB });
  });
  const png = solidPng(8, 8, [96, 132, 168]);
  await page.route('https://lh3.googleusercontent.com/**', (r) => r.fulfill({ status: 200, contentType: 'image/png', headers: CORS, body: png }));
  await page.route('https://places.googleapis.com/**', async (r: Route) => {
    const req = r.request();
    const h = req.headers();
    m.requests.push({ method: req.method(), url: req.url(), auth: h['authorization'], project: h['x-goog-user-project'] });
    if (req.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: CORS });
    const json = (status: number, body: unknown) => r.fulfill({ status, headers: CORS, contentType: 'application/json', body: JSON.stringify(body) });
    if (m.fail) return json(m.fail.status, { error: { code: m.fail.status, status: m.fail.code, message: m.fail.message } });
    const u = new URL(req.url());
    if (u.pathname.endsWith('/media')) return json(200, { name: u.pathname.slice(4), photoUri: 'https://lh3.googleusercontent.com/test-photo.png' });
    const body = JSON.parse(req.postData() ?? '{}') as { textQuery?: string; locationRestriction?: { circle?: { center?: { latitude: number; longitude: number } } } };
    if (u.pathname.endsWith(':searchNearby')) {
      const c = body.locationRestriction?.circle?.center ?? { latitude: 41.01, longitude: 28.97 };
      return json(200, { places: nearby(c.latitude, c.longitude) });
    }
    if (u.pathname.endsWith(':searchText')) {
      const hit = SAVED[body.textQuery ?? ''];
      return json(200, { places: hit ? [hit] : [] });
    }
    return json(404, { error: { code: 404, status: 'NOT_FOUND', message: 'no' } });
  });
  return m;
}

/** Keyless sources answer "nothing found"; images are a 1x1 PNG; any other external host is refused. */
export async function quietWorld(page: Page, seen?: string[]): Promise<void> {
  const PNG = solidPng(2, 2, [200, 200, 200]);
  await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost|accounts\.google\.com|places\.googleapis\.com|lh3\.googleusercontent\.com)/, (r) => {
    const req = r.request();
    const u = new URL(req.url());
    seen?.push(u.host);
    if (req.resourceType() === 'image') return r.fulfill({ status: 200, contentType: 'image/png', body: PNG });
    const ok = /nominatim|overpass|wikidata|wikipedia|wikimedia|open-meteo|frankfurter|openstreetmap\.de/.test(u.host);
    if (!ok) return r.abort();
    const body = /interpreter/.test(u.pathname) ? '{"version":0.6,"elements":[]}' : /open-meteo/.test(u.host) ? '{}' : /sparql/.test(u.pathname) ? '{"results":{"bindings":[]}}' : /wikipedia/.test(u.host) ? '{"query":{"pages":[]}}' : '[]';
    return r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body });
  });
}
