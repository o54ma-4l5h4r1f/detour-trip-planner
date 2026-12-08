import type { Page, Route } from '@playwright/test';

/** Invented places only. Coordinates are in Istanbul so the app's border lookup says "TR". */
export interface Spot {
  name: string;
  lat: number;
  lng: number;
  address?: string;
  /** OSM tags of the object near the saved place (undefined = nothing there). */
  osm?: Record<string, string>;
  /** Saved name differs from the OSM name (low-confidence match). */
  osmName?: string;
}

export const ADDR = 'Test Sk. 1, 34110 Fatih/İstanbul, Türkiye';
export const SPOTS: Spot[] = [
  { name: 'Alpha Test Lokantası', lat: 41.0100, lng: 28.9700, address: ADDR, osm: { amenity: 'restaurant', opening_hours: 'Mo-Su 03:00-03:30' } },
  { name: 'Beta Testhane', lat: 41.0120, lng: 28.9740, address: ADDR, osm: { tourism: 'museum', opening_hours: 'Mo-Su 03:00-03:30' } },
  { name: 'Gamma Teststop', lat: 41.0150, lng: 28.9780, address: ADDR, osm: { shop: 'books' }, osmName: 'Zzyzx Hardware Depot' },
  { name: 'Delta Testspot', lat: 41.0170, lng: 28.9800, address: ADDR, osm: { amenity: 'restaurant' } },
  { name: 'Epsilon Testcorner', lat: 41.0190, lng: 28.9820, address: ADDR, osm: { tourism: 'museum', opening_hours: 'Mo-Su 03:00-03:30' } },
  { name: 'Faraway Testfield', lat: 41.3500, lng: 29.4000, osm: { natural: 'peak' } },
];
export const NAME_ONLY = [
  { name: 'Zeta Test Bazaar', cid: '555001', lat: 41.0210, lng: 28.9840 },
  { name: 'Nonexistent Eta Spot', cid: '555002' },
];

/** Takeout file: mapped spots plus places saved by name only (no coordinates). */
export function takeout(spots: Spot[] = SPOTS, nameOnly: Array<{ name: string; cid: string }> = NAME_ONLY): { name: string; mimeType: string; buffer: Buffer } {
  const features: unknown[] = spots.map((s, i) => ({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [s.lng, s.lat] },
    properties: {
      date: '2025-01-01T00:00:00Z',
      google_maps_url: `http://maps.google.com/?cid=${7000 + i}`,
      location: { name: s.name, ...(s.address ? { address: s.address } : {}), country_code: 'TR' },
    },
  }));
  for (const n of nameOnly) {
    features.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [0, 0] },
      properties: { date: '2025-01-02T00:00:00Z', google_maps_url: `http://maps.google.com/?cid=${n.cid}`, location: { name: n.name, country_code: 'TR' } },
    });
  }
  return { name: 'Saved Places.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ type: 'FeatureCollection', features })) };
}

const rad = (d: number): number => (d * Math.PI) / 180;
const distM = (a: [number, number], b: [number, number]): number => {
  const s = Math.sin(rad(b[0] - a[0]) / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(rad(b[1] - a[1]) / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.sqrt(s));
};

export interface Mocks {
  overpass: { requests: number; ok: number; failed: number };
  nominatimSearch: string[];
  nominatimReverse: number;
  /** Overpass answers wait until this is called (default: no gate). */
  hold(): void;
  release(): void;
  /** Overpass requests (counted per request) to fail before recovering. */
  failFirst(n: number): void;
  blocked: string[];
  nominatimDetail: number;
}

/**
 * Overpass / Nominatim / Wikimedia answered by hand-written OSM-shaped JSON; every other third-party request
 * (map tiles, routing, weather, FX) is refused so nothing touches the network.
 */
export async function mockApis(page: Page, opts: { delayMs?: number; spots?: Spot[]; overpassDown?: boolean } = {}): Promise<Mocks> {
  const spots = opts.spots ?? SPOTS;
  let gate: Promise<void> | null = null;
  let open: () => void = () => undefined;
  let failLeft = 0;
  const m: Mocks = {
    overpass: { requests: 0, ok: 0, failed: 0 },
    nominatimSearch: [],
    nominatimReverse: 0,
    hold: () => {
      gate = new Promise((r) => (open = r));
    },
    release: () => {
      open();
      gate = null;
    },
    failFirst: (n) => (failLeft = n),
    blocked: [],
    nominatimDetail: 0,
  };

  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
  await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, (r: Route) => {
    const u = new URL(r.request().url());
    // map tiles: blank images (a failing tile source makes the map switch sources)
    if (r.request().resourceType() === 'image') return r.fulfill({ status: 200, contentType: 'image/png', body: PNG });
    m.blocked.push(u.host);
    return r.abort();
  });

  await page.route(/\/(api\/)?interpreter$/, async (r) => {
    m.overpass.requests++;
    if (gate) await gate;
    if (opts.delayMs) await new Promise((x) => setTimeout(x, opts.delayMs));
    if (opts.overpassDown || failLeft > 0) {
      failLeft--;
      m.overpass.failed++;
      return r.fulfill({ status: 502, contentType: 'text/html', body: '<html>Bad gateway</html>' });
    }
    const q = decodeURIComponent((r.request().postData() ?? '').replace(/^data=/, '').replace(/\+/g, ' '));
    const els: unknown[] = [];
    const seen = new Set<number>();
    for (const c of q.matchAll(/around:(\d+),(-?[\d.]+),(-?[\d.]+)/g)) {
      const rad0 = Number(c[1]);
      const at: [number, number] = [Number(c[2]), Number(c[3])];
      spots.forEach((s, i) => {
        if (!s.osm || seen.has(i) || distM(at, [s.lat, s.lng]) > rad0) return;
        seen.add(i);
        els.push({ type: 'node', id: 9000 + i, lat: s.lat, lon: s.lng, tags: { name: s.osmName ?? s.name, ...s.osm } });
      });
    }
    m.overpass.ok++;
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ version: 0.6, elements: els }) });
  });

  await page.route(/nominatim\.openstreetmap\.org\/search/, (r) => {
    const q = new URL(r.request().url()).searchParams.get('q') ?? '';
    m.nominatimSearch.push(q);
    const hit = NAME_ONLY.find((n) => 'lat' in n && q.startsWith(n.name));
    const body = hit && 'lat' in hit
      ? [{
          osm_type: 'node', osm_id: 424242, lat: String(hit.lat), lon: String(hit.lng), category: 'shop', type: 'mall', importance: 0.5,
          name: hit.name, display_name: `${hit.name}, Test Sk., Fatih, İstanbul, Türkiye`, address: { country_code: 'tr' },
          extratags: { opening_hours: 'Mo-Su 10:00-20:00' },
        }]
      : [];
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
  await page.route(/nominatim\.openstreetmap\.org\/reverse/, (r) => {
    m.nominatimReverse++;
    const u = new URL(r.request().url());
    if (u.searchParams.get('zoom') === '18') {
      // nearest OSM object at building zoom, with class/type and extratags
      m.nominatimDetail++;
      const at: [number, number] = [Number(u.searchParams.get('lat')), Number(u.searchParams.get('lon'))];
      const s = spots.find((x) => x.osm && distM(at, [x.lat, x.lng]) < 30);
      const key = s?.osm ? ['amenity', 'tourism', 'shop', 'natural'].find((k) => s.osm![k]) : undefined;
      const body = s && key
        ? { osm_type: 'node', osm_id: 7000, lat: String(s.lat), lon: String(s.lng), category: key, type: s.osm![key], name: s.osmName ?? s.name, display_name: s.name, address: { country_code: 'tr' }, extratags: s.osm!.opening_hours ? { opening_hours: s.osm!.opening_hours } : {} }
        : { error: 'Unable to geocode' };
      return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    }
    const far = Number(u.searchParams.get('lat')) > 41.2;
    return r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ address: { city: far ? 'Farville' : 'Testville', state: 'Test Province', country: 'Türkiye', country_code: 'tr' } }),
    });
  });
  await page.route(/(wikipedia\.org|wikidata\.org|wikimedia\.org)/, (r) =>
    r.fulfill({ status: 200, contentType: 'application/json', body: '{}' }),
  );
  return m;
}
