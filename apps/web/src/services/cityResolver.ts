import type { ReverseGeocoder } from '@detour/providers';
import { localCityResolver, type CityInfo, type CityResolver } from '../lib/cities';

/**
 * The resolver used at import time: the local address parser (instant, offline). Better names (reverse geocoding)
 * arrive afterwards through the background Enricher, which keeps the user's city selection stable.
 */
export let cityResolver: CityResolver = localCityResolver;
export function setCityResolver(r: CityResolver): void {
  cityResolver = r;
}

/** A network-backed resolver: Nominatim through the shared 1 req/s queue, cached by the geocoder. */
export function reverseCityResolver(geocoder: ReverseGeocoder, maxResolve = 8): CityResolver {
  return {
    async resolve(places) {
      const out = new Map<string, CityInfo>();
      const pts = places.flatMap((p) => (p.coords ? [{ id: p.id, lat: p.coords.lat, lng: p.coords.lng }] : []));
      for (let i = 0; i < pts.length; i += maxResolve) {
        const { results } = await geocoder.reverseBatch(pts.slice(i, i + maxResolve), maxResolve);
        for (const [id, g] of Object.entries(results)) {
          if (g.city) out.set(id, { city: g.city, ...(g.region ? { region: g.region } : {}) });
        }
      }
      return out;
    },
  };
}
