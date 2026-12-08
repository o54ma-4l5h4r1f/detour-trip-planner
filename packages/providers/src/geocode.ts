import type { ReverseGeocode } from '@detour/shared/src/api';
import { cached, coordKey, DAY, peek, ProviderError, resolveDeps, upstreamJson, type ProviderDeps } from './core';

const TTL = 90 * DAY;
/** Max uncached coordinates resolved per reverseBatch call. */
export const BATCH_RESOLVE = 8;

// Nominatim allows 1 request/second. Serialise upstream calls best-effort; the chain is
// module-level so every instance in the same page/isolate shares it.
let spacingMs = 1100;
let chain: Promise<unknown> = Promise.resolve();
let lastAt = 0;
/** Test hook. */
export const setGeocodeSpacing = (ms: number): void => {
  spacingMs = ms;
  lastAt = 0;
};

/** Shared Nominatim queue (>= 1.1 s between requests); every Nominatim call must go through it. */
export function throttled<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(async () => {
    const wait = lastAt + spacingMs - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    try {
      return await fn();
    } finally {
      lastAt = Date.now();
    }
  });
  chain = run.catch(() => undefined);
  return run;
}

interface NominatimReverse {
  error?: string;
  address?: Record<string, string>;
}

export function parseNominatim(res: NominatimReverse): ReverseGeocode {
  const a = res.address;
  if (!a) return {};
  const out: ReverseGeocode = {};
  const city = a.city ?? a.town ?? a.village ?? a.municipality ?? a.county;
  const region = a.state ?? a.region ?? a.province ?? a.state_district;
  if (city) out.city = city;
  if (region) out.region = region;
  if (a.country) out.country = a.country;
  if (a.country_code) out.countryCode = a.country_code.toUpperCase();
  return out;
}

export interface GeocodePoint {
  id: string;
  lat: number;
  lng: number;
}
export interface ReverseBatchResult {
  results: Record<string, ReverseGeocode>;
  pending: string[];
}
export interface GeocodeOptions extends ProviderDeps {
  /**
   * Sent as User-Agent when given. Browsers forbid setting it, so web clients leave it
   * unset; servers (the worker) pass an identifying string.
   */
  userAgent?: string;
}

const geoKey = (lat: number, lng: number): string => `geo:${coordKey(lat, 3)},${coordKey(lng, 3)}`;

export interface ReverseGeocoder {
  reverse(lat: number, lng: number): Promise<ReverseGeocode>;
  /** Answers from cache, dedupes by rounded coordinate, resolves at most `maxResolve` uncached. */
  reverseBatch(points: GeocodePoint[], maxResolve?: number): Promise<ReverseBatchResult>;
}

/** Nominatim reverse geocoding (keyless, CORS-enabled). Cached 90 d by coords rounded to 3 decimals. */
export function createReverseGeocoder(opts: GeocodeOptions = {}): ReverseGeocoder {
  const { fetch, cache } = resolveDeps(opts);

  const reverse = (lat: number, lng: number): Promise<ReverseGeocode> =>
    cached(cache, geoKey(lat, lng), TTL, () =>
      throttled(async () => {
        const url =
          'https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=10&accept-language=en' +
          `&addressdetails=1&lat=${coordKey(lat, 3)}&lon=${coordKey(lng, 3)}`;
        const headers: Record<string, string> = { Accept: 'application/json' };
        if (opts.userAgent) headers['User-Agent'] = opts.userAgent;
        return parseNominatim(await upstreamJson<NominatimReverse>(fetch, 'Geocoding service', url, { headers }));
      }),
    );

  return {
    reverse,
    async reverseBatch(points, maxResolve = BATCH_RESOLVE) {
      if (points.length > 200) throw new ProviderError(400, 'bad_request', 'At most 200 points per batch');
      const groups = new Map<string, { lat: number; lng: number; ids: string[] }>();
      for (const p of points) {
        const k = geoKey(p.lat, p.lng);
        const g = groups.get(k);
        if (g) g.ids.push(p.id);
        else groups.set(k, { lat: p.lat, lng: p.lng, ids: [p.id] });
      }
      const results: Record<string, ReverseGeocode> = {};
      const pending: string[] = [];
      let budget = maxResolve;
      for (const [key, g] of groups) {
        let value = await peek<ReverseGeocode>(cache, key);
        if (!value && budget > 0) {
          budget--;
          try {
            value = await reverse(g.lat, g.lng);
          } catch {
            value = null;
          }
        }
        if (value) for (const id of g.ids) results[id] = value;
        else pending.push(...g.ids);
      }
      return { results, pending };
    },
  };
}
