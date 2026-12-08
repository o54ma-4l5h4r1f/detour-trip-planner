/**
 * Opt-in network tests: `LIVE=1 npx vitest run packages/providers/src/wiki/live.test.ts`.
 * Real Wikipedia / Wikidata / Nominatim / Overpass calls around three city centres on different continents; prints
 * a report (counts per source, time to first batch, total time, share with photos / hours, category histogram).
 * Slow and network dependent: never part of the normal suite.
 */
import { describe, expect, it } from 'vitest';
import { CompositePlacesProvider, SOURCE_IDS, type SourceId } from '../places/composite';
import type { PlaceDetails } from '../places/types';
import { nominatimNearby } from './nominatimNearby';
import { wikidataNearby } from './wikidataNearby';
import { wikipediaNearby } from './wikipediaNearby';
import { MemoryCache } from '../core';

const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
const LIVE = env.LIVE === '1';
const UA = 'DetourTripPlanner-livetest/0.1 (open-source trip planner; keyless public APIs)';
const headers = { 'User-Agent': UA };
const log = (...a: unknown[]): void => console.info('[live]', ...a);

const CENTRES = [
  { name: 'Istanbul (Sultanahmet)', lat: 41.0054, lng: 28.9768 },
  { name: 'Nairobi (CBD)', lat: -1.2864, lng: 36.8172 },
  { name: 'Mexico City (Zocalo)', lat: 19.4326, lng: -99.1332 },
];

const share = (xs: PlaceDetails[], f: (p: PlaceDetails) => boolean): string => (xs.length ? `${Math.round((100 * xs.filter(f).length) / xs.length)}%` : 'n/a');
const histogram = (xs: PlaceDetails[]): Record<string, number> => {
  const h: Record<string, number> = {};
  for (const p of xs) h[p.category] = (h[p.category] ?? 0) + 1;
  return Object.fromEntries(Object.entries(h).sort((a, b) => b[1] - a[1]));
};
const TIMEOUT = 120_000;

describe.skipIf(!LIVE)('wiki sources (live)', () => {
  const c = CENTRES[0]!;
  const deps = () => ({ fetch: globalThis.fetch, cache: new MemoryCache(), headers });

  it('Wikipedia GeoSearch', async () => {
    const t = Date.now();
    const r = await wikipediaNearby(deps(), { lat: c.lat, lng: c.lng, radiusM: 5000 });
    log('wikipedia', `${Date.now() - t} ms`, r.length, 'photos', share(r, (p) => p.photos.length > 0), JSON.stringify(histogram(r)));
    expect(r.length).toBeGreaterThan(5);
  }, TIMEOUT);

  it('Wikidata SPARQL', async () => {
    const t = Date.now();
    const r = await wikidataNearby(deps(), { lat: c.lat, lng: c.lng, radiusM: 5000 });
    log('wikidata', `${Date.now() - t} ms`, r.items.length, 'rejected', r.rejected.length, 'failed tiers', r.failed, 'photos', share(r.items, (p) => p.photos.length > 0), JSON.stringify(histogram(r.items)));
    expect(r.items.length).toBeGreaterThan(20);
  }, TIMEOUT);

  it('Nominatim keyword searches', async () => {
    const t = Date.now();
    const r = await nominatimNearby({ fetch: globalThis.fetch, cache: new MemoryCache(), userAgent: UA }, { lat: c.lat, lng: c.lng, radiusM: 5000 });
    log('nominatim', `${Date.now() - t} ms`, r.items.length, `failed ${r.failed}/${r.asked}`, 'hours', share(r.items, (p) => !!p.hours), JSON.stringify(histogram(r.items)));
    expect(r.items.length).toBeGreaterThan(20);
  }, TIMEOUT);

  for (const centre of CENTRES) {
    it(`composite around ${centre.name}`, async () => {
      const provider = new CompositePlacesProvider({
        cache: new MemoryCache(),
        headers,
        nominatimUserAgent: UA,
        osmOptions: { headers, nominatimUserAgent: UA },
      });
      const t0 = Date.now();
      let first: number | null = null;
      const firstBy: Partial<Record<SourceId, number>> = {};
      const res = await provider.nearbyStream(
        { lat: centre.lat, lng: centre.lng, radiusM: 5000 },
        {
          onBatch: (s, items) => {
            if (items.length === 0) return;
            first ??= Date.now() - t0;
            firstBy[s] ??= Date.now() - t0;
          },
        },
      );
      const total = Date.now() - t0;
      const per = SOURCE_IDS.map((id) => `${id}=${res.statuses[id].state}/${res.statuses[id].count}${res.statuses[id].partial ? '(partial)' : ''}@${res.statuses[id].endMs}ms`).join(' ');
      log(centre.name, `first batch ${first} ms, total ${total} ms, merged ${res.items.length}`);
      log('  sources', per);
      log('  first batch per source (ms)', JSON.stringify(firstBy));
      log('  with photos', share(res.items, (p) => p.photos.length > 0), ' with hours', share(res.items, (p) => !!p.hours), ' with website', share(res.items, (p) => !!p.website));
      log('  categories', JSON.stringify(histogram(res.items)));
      log('  sample', res.items.slice(0, 5).map((p) => `${p.name} [${p.category} ${p.popularity}]`).join(' | '));
      expect(res.items.length).toBeGreaterThan(20);
      for (const id of SOURCE_IDS) expect(res.statuses[id].state).not.toBe('pending');
    }, TIMEOUT);
  }
});
