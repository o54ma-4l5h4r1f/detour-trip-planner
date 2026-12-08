/**
 * Fallback for the details track when Overpass is down: Nominatim `reverse` at building zoom returns the nearest
 * OSM object with its class/type and extratags (opening_hours, website, wikidata). It is accepted only when the
 * object's NAME matches the saved place's name; everything goes through the provider's shared 1 req/s queue.
 */
import { nameSimilarity, parseOpeningHours, tagsToCategory, typicalVisitMinutes } from '@detour/providers';
import { throttled } from '@detour/providers/src/geocode';
import { mapsUrlFor, type PlaceDetails, type PlaceRef } from '@detour/shared';

interface Hit {
  osm_type?: string;
  osm_id?: number;
  lat?: string;
  lon?: string;
  category?: string;
  type?: string;
  name?: string;
  display_name?: string;
  address?: Record<string, string>;
  extratags?: Record<string, string>;
  namedetails?: Record<string, string>;
  error?: string;
}

export async function nominatimDetails(ref: PlaceRef, signal?: AbortSignal, f: typeof fetch = (i, o) => fetch(i, o)): Promise<PlaceDetails | null> {
  if (!ref.name || typeof ref.lat !== 'number' || typeof ref.lng !== 'number') return null;
  const url =
    'https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&addressdetails=1&extratags=1&namedetails=1&accept-language=en' +
    `&lat=${ref.lat.toFixed(6)}&lon=${ref.lng.toFixed(6)}`;
  const hit = await throttled(async () => {
    if (signal?.aborted) throw new Error('aborted');
    const res = await f(url, { headers: { Accept: 'application/json' }, ...(signal ? { signal } : {}) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as Hit;
  });
  const names = [hit.name, ...Object.values(hit.namedetails ?? {})].filter((s): s is string => !!s);
  let sim = 0;
  for (const n of names) sim = Math.max(sim, nameSimilarity(ref.name, n), nameSimilarity(ref.name.split(',')[0] ?? ref.name, n));
  const x = hit.extratags ?? {};
  const tags: Record<string, string> = { ...x };
  if (hit.category && hit.type) tags[hit.category] = hit.type;
  const category = tagsToCategory(tags);
  const coords = hit.lat && hit.lon ? { lat: Number(hit.lat), lng: Number(hit.lon) } : null;
  const place: PlaceDetails = {
    placeId: hit.osm_type && hit.osm_id ? `osm:${hit.osm_type}/${hit.osm_id}` : 'osm:reverse',
    name: hit.name ?? ref.name,
    address: hit.display_name ?? '',
    coords,
    category,
    providerTypes: hit.category && hit.type ? [`${hit.category}=${hit.type}`] : [],
    rating: null,
    ratingCount: null,
    priceLevel: null,
    hours: parseOpeningHours(x.opening_hours),
    visitMinutes: typicalVisitMinutes(tags, category),
    photos: [],
    indoor: false,
    mapsUrl: mapsUrlFor({ coords, name: ref.name }),
    resolved: coords !== null,
    source: 'osm',
    // same convention as the provider: >= 0.6 only when the names really agree
    matchConfidence: sim >= 0.6 ? Math.round(sim * 100) / 100 : Math.min(Math.round(sim * 100) / 100, 0.59),
  };
  if (x.website ?? x['contact:website']) place.website = x.website ?? x['contact:website'];
  const cc = hit.address?.country_code;
  if (cc) place.countryCode = cc.toUpperCase();
  return place;
}
