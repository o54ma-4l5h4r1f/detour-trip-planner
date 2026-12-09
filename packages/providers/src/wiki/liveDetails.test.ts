/**
 * Opt-in network tests: `LIVE=1 npx vitest run packages/providers/src/wiki/liveDetails.test.ts`.
 *  1. details for well-known places in 3 countries (Google-Maps-style names, rounded coordinates), keyless: reports
 *     match rate, photos found, time and requests per service.
 *  2. Discover around two city centres with Overpass unreachable/ignored: food + café counts, time, statuses.
 * Slow (Nominatim 1 req/s) and network dependent: never part of the normal suite.
 */
import { describe, expect, it } from 'vitest';
import { MemoryCache } from '../core';
import { CompositePlacesProvider } from '../places/composite';
import type { PlaceRef } from '../places/types';

const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
const LIVE = env.LIVE === '1';
const UA = 'DetourTripPlanner-livetest/0.1 (open-source trip planner; keyless public APIs)';
const log = (...a: unknown[]): void => console.info('[live]', ...a);
const TIMEOUT = 240_000;

const REFS: (PlaceRef & { expect: string })[] = [
  { name: 'Hagia Sophia Grand Mosque', lat: 41.0086, lng: 28.9802, countryCode: 'TR', expect: 'Q12506' },
  { name: 'Topkapi Palace Museum', lat: 41.0115, lng: 28.9834, countryCode: 'TR', expect: 'Q170495' },
  { name: 'Galata Tower', lat: 41.0256, lng: 28.9744, countryCode: 'TR', expect: 'Q91274' },
  { name: 'Musée du Louvre', lat: 48.8606, lng: 2.3376, countryCode: 'FR', expect: 'Q19675' },
  { name: 'Tour Eiffel', lat: 48.8584, lng: 2.2945, countryCode: 'FR', expect: 'Q243' },
  { name: 'Cathédrale Notre-Dame de Paris', lat: 48.853, lng: 2.3499, countryCode: 'FR', expect: 'Q2981' },
  { name: 'Great Pyramid of Giza', lat: 29.9792, lng: 31.1342, countryCode: 'EG', expect: 'Q37200' },
  { name: 'جامع الأزهر', lat: 30.0456, lng: 31.2623, countryCode: 'EG', expect: 'Q312342' },
  { name: 'Café de Flore', lat: 48.8541, lng: 2.3326, countryCode: 'FR', expect: '' },
];

describe.skipIf(!LIVE)('keyless saved-place details (live)', () => {
  it('9 places in 3 countries (8 landmarks + 1 cafe)', async () => {
    const c = new CompositePlacesProvider({ cache: new MemoryCache(), nominatimUserAgent: UA, headers: { 'User-Agent': UA } });
    const t0 = Date.now();
    const seen: string[] = [];
    const rep = await c.detailsBatchReport(REFS.map(({ expect: _e, ...r }) => r), {
      photos: true,
      overpass: 'never',
      onPlace: (u) => seen.push(`${((Date.now() - t0) / 1000).toFixed(1)}s #${u.index}${u.final ? ' final' : ''}`),
    });
    const ms = Date.now() - t0;
    let matched = 0;
    let right = 0;
    let photos = 0;
    rep.places.forEach((p, i) => {
      const e = REFS[i]!;
      const ok = !!p && (p.matchConfidence ?? 0) >= 0.6;
      if (ok) matched++;
      if (p?.wikidata && p.wikidata === e.expect) right++;
      if ((p?.photos.length ?? 0) > 0) photos++;
      log(e.name, '->', ok ? `${p?.source} ${p?.wikidata ?? p?.placeId} conf ${p?.matchConfidence} cat ${p?.category} photos ${p?.photos.length} hours ${p?.hours ? 'yes' : 'no'}` : 'NO MATCH', '| tried', rep.reports[i]?.tried.join(','));
    });
    log(`details: matched ${matched}/${REFS.length}, expected-QID ${right}/${REFS.length - 1}, with photos ${photos}/${REFS.length}, ${ms} ms, requests`, JSON.stringify(rep.requests), 'failed requests:', JSON.stringify(rep.errors));
    log('stream', seen.join(' | '));
    expect(matched).toBeGreaterThanOrEqual(6);
  }, TIMEOUT);
});

const CENTRES = [
  { name: 'Istanbul (Sultanahmet)', lat: 41.0054, lng: 28.9768 },
  { name: 'Paris (Notre-Dame)', lat: 48.853, lng: 2.3499 },
];
describe.skipIf(!LIVE)('Discover without Overpass (live)', () => {
  for (const centre of CENTRES)
    it(`nearbyStream ${centre.name}, radius 3 km`, async () => {
      const c = new CompositePlacesProvider({ cache: new MemoryCache(), nominatimUserAgent: UA, headers: { 'User-Agent': UA }, osmOptions: { headers: { 'User-Agent': UA } } });
      const t0 = Date.now();
      const marks: string[] = [];
      const r = await c.nearbyStream({ lat: centre.lat, lng: centre.lng, radiusM: 3000, limit: 600 }, {
        onBatch: (s, items, v) => marks.push(`${((Date.now() - t0) / 1000).toFixed(0)}s ${s}+${items.length}=${v.items.length}`),
      });
      const food = r.items.filter((p) => p.category === 'food').length;
      const cafe = r.items.filter((p) => p.category === 'cafe').length;
      log(centre.name, `${Date.now() - t0} ms`, 'total', r.items.length, 'food', food, 'cafe', cafe, 'coverage', r.everydayCoverage, 'degraded', r.degraded);
      log('statuses', JSON.stringify(Object.values(r.statuses).map((s) => `${s.id}:${s.state}${s.partial ? '(partial)' : ''}:${s.count}${s.error ? `:${s.error}` : ''}`)));
      log('growth', marks.join(' | '));
      expect(r.items.length).toBeGreaterThan(20);
    }, TIMEOUT);
});

describe.skipIf(!LIVE)('Nominatim reverse acceptance on everyday places (live)', () => {
  it('10 cafes/restaurants found by Nominatim, re-resolved from their name + a point ~12 m off', async () => {
    const { nominatimNearby } = await import('./nominatimNearby');
    const cache = new MemoryCache();
    const found = await nominatimNearby({ fetch: globalThis.fetch, cache, userAgent: UA }, { lat: 48.8575, lng: 2.3622, radiusM: 800, categories: ['cafe'], maxRequests: 1 });
    const sample = found.items.filter((p) => p.coords).slice(0, 10);
    const refs: PlaceRef[] = sample.map((p) => ({ name: p.name, lat: (p.coords?.lat ?? 0) + 0.0001, lng: (p.coords?.lng ?? 0) + 0.00005, countryCode: 'FR' }));
    const c = new CompositePlacesProvider({ cache: new MemoryCache(), nominatimUserAgent: UA, headers: { 'User-Agent': UA } });
    const t0 = Date.now();
    const rep = await c.detailsBatchReport(refs, { overpass: 'never', maxNominatim: 30 });
    const bySource: Record<string, number> = {};
    rep.reports.forEach((r) => (bySource[r.source] = (bySource[r.source] ?? 0) + 1));
    const hours = rep.places.filter((p) => p?.hours).length;
    log(`reverse: ${sample.length} places, accepted ${rep.reports.filter((r) => r.source !== 'none').length}, by source ${JSON.stringify(bySource)}, with hours ${hours}, ${Date.now() - t0} ms, requests`, JSON.stringify(rep.requests), 'errors', JSON.stringify(rep.errors));
    rep.reports.forEach((r, i) => log('  ', refs[i]?.name, '->', r.source, r.confidence));
    expect(sample.length).toBeGreaterThan(3);
  }, TIMEOUT);
});
