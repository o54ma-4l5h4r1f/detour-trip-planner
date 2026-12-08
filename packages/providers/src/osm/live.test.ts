/**
 * Opt-in network tests: `LIVE=1 npx vitest run packages/providers/src/osm/live.test.ts`.
 * They hit the real public Overpass / Nominatim / Wikimedia endpoints, so they are slow and can be flaky
 * (public Overpass mirrors rate-limit); they never run in the normal suite.
 */
import { describe, expect, it } from 'vitest';
import type { PlaceDetails } from '@detour/shared';
import { OsmPlacesProvider } from './OsmPlacesProvider';

const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
const LIVE = env.LIVE === '1';
const TIMEOUT = 240_000;
const log = (...a: unknown[]): void => console.info('[live]', ...a);

describe.skipIf(!LIVE)('OsmPlacesProvider (live)', () => {
  // Node sends no browser User-Agent; the public servers answer 403/429 without one (and Nominatim rejects a faked
  // Chrome UA from Node with "629"). Use an identifying UA. Browsers need none of this.
  const UA = 'DetourTripPlanner-livetest/0.1';
  const provider = new OsmPlacesProvider({ headers: { 'User-Agent': UA }, nominatimUserAgent: UA });

  it(
    'details for 3 world-famous landmarks by name + coordinates',
    async () => {
      const refs = [
        { name: 'Eiffel Tower', lat: 48.8584, lng: 2.2945 },
        { name: 'Colosseum', lat: 41.8902, lng: 12.4924 },
        { name: 'Sagrada Família', lat: 41.4036, lng: 2.1744 },
      ];
      const t0 = Date.now();
      const out: PlaceDetails[] = [];
      for (const r of refs) {
        const t = Date.now();
        const d = await provider.details(r);
        log(r.name, `${Date.now() - t} ms`, JSON.stringify({ id: d?.placeId, cat: d?.category, conf: d?.matchConfidence, hours: !!d?.hours, photos: d?.photos.length, pop: d?.popularity, wd: d?.wikidata }));
        expect(d).not.toBeNull();
        if (d) out.push(d);
      }
      log('total', `${Date.now() - t0} ms`);
      expect(out.some((d) => d.hours !== null || d.photos.length > 0)).toBe(true);
      for (const d of out) {
        expect(['viewpoint', 'culture', 'activity']).toContain(d.category);
        expect(d.matchConfidence ?? 0).toBeGreaterThan(0.6);
      }
    },
    TIMEOUT,
  );

  it(
    'name-only lookup (no coordinates) via Nominatim',
    async () => {
      const t = Date.now();
      const d = await provider.details({ ftid: '0x0:0x0', name: 'Brandenburg Gate, Berlin, Germany' });
      log('name-only', `${Date.now() - t} ms`, JSON.stringify({ resolved: d?.resolved, coords: d?.coords, cat: d?.category, cc: d?.countryCode, conf: d?.matchConfidence }));
      expect(d?.resolved).toBe(true);
      expect(d?.coords?.lat).toBeGreaterThan(52.5);
      expect(d?.coords?.lat).toBeLessThan(52.53);
      expect(d?.countryCode).toBe('DE');
    },
    TIMEOUT,
  );

  it(
    'nearby in a city centre',
    async () => {
      const t = Date.now();
      const res = await provider.nearby({ lat: 48.8566, lng: 2.3522, radiusM: 1000, limit: 100 });
      const cats = new Set(res.map((p) => p.category));
      log('nearby', `${Date.now() - t} ms`, res.length, [...cats].join(','), `hours=${res.filter((p) => p.hours).length}`, `photoTag=${res.filter((p) => p.photos.length).length}`, `wikidata=${res.filter((p) => p.wikidata).length}`, 'top:', res.slice(0, 5).map((p) => `${p.name}(${p.popularity})`).join(' | '));
      expect(res.length).toBeGreaterThan(10);
      expect(cats.size).toBeGreaterThanOrEqual(3);
    },
    TIMEOUT,
  );
});
