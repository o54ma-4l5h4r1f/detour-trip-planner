/**
 * Everyday places that Wikipedia and Wikidata do not list (restaurants, cafés, bakeries, parks, markets ...) from
 * Nominatim's bounded "special phrase" search (`q=restaurant&viewbox=...&bounded=1`): one request per keyword, all
 * through the shared 1 request/second queue (geocode.ts `throttled`), most valuable keyword first, at most
 * `MAX_NOMINATIM_REQUESTS` per Discover query, stopping as soon as the caller aborts.
 * Verified 2026-12: returns class/type, name and often `extratags` (opening_hours, website, wikidata, wikimedia_commons).
 * Importance is ~0 for ordinary shops and cafés and 0.4-0.6 for landmarks, so popularity is only a mild signal here.
 */
import { mapsUrlFor, haversineM, type Category, type LatLng } from '@detour/shared';
import { cached, fnv1a, coordKey, HOUR, ProviderError, type KeyValueCache } from '../core';
import { throttled } from '../geocode';
import { parseOpeningHours } from '../osm/openingHours';
import { commonsFileUrl, commonsFromTags, commonsPageUrl } from '../osm/photos';
import { isIndoor, tagsToCategory, typicalVisitMinutes, type Tags } from '../osm/tags';
import type { PlaceDetails } from '../places/types';

export const NOMINATIM_SEARCH = 'https://nominatim.openstreetmap.org/search';
export const MAX_NOMINATIM_REQUESTS = 8;
const TTL = 6 * HOUR;
/** Nominatim returns 40 at most per request; a dense city has far more restaurants than that. */
const LIMIT = 40;
/** Food and drink keywords only search this close to the centre (the 40 hits would be a random sample of a huge area). */
const NEAR_FOOD_KM = 2;

export interface Keyword {
  q: string;
  /** Categories this keyword can deliver (a Discover query asking for others skips it). */
  cats: readonly Category[];
  /** Cap on the half-width of the search box, km. */
  maxKm?: number;
}
/** Most valuable first. */
export const KEYWORDS: readonly Keyword[] = [
  { q: 'restaurant', cats: ['food'], maxKm: NEAR_FOOD_KM },
  { q: 'cafe', cats: ['cafe'], maxKm: NEAR_FOOD_KM },
  { q: 'museum', cats: ['culture'] },
  { q: 'park', cats: ['nature'] },
  { q: 'bakery', cats: ['cafe'], maxKm: NEAR_FOOD_KM },
  { q: 'market', cats: ['shopping'] },
  { q: 'mall', cats: ['shopping'] },
  { q: 'viewpoint', cats: ['viewpoint'] },
];

export interface NominatimHit {
  osm_type?: string;
  osm_id?: number;
  lat?: string;
  lon?: string;
  category?: string;
  class?: string;
  type?: string;
  importance?: number;
  name?: string;
  display_name?: string;
  address?: Record<string, string>;
  extratags?: Record<string, string> | null;
  namedetails?: Record<string, string> | null;
}

/** Popularity 0..60 from Nominatim importance (0..1), +15 for a Wikidata link; capped at 75. */
export const popularityFromImportance = (importance: number | undefined, hasWikidata: boolean): number =>
  Math.min(75, Math.round(Math.max(0, Math.min(1, importance ?? 0)) * 60) + (hasWikidata ? 15 : 0));

const addressOf = (a: Record<string, string> | undefined): string => {
  if (!a) return '';
  const street = [a.road ?? a.pedestrian ?? a.footway, a.house_number].filter(Boolean).join(' ');
  return [street, a.suburb ?? a.neighbourhood, a.city ?? a.town ?? a.village].filter(Boolean).join(', ');
};

/** One Nominatim hit -> place, or null when it is unnamed or not one of the app's categories. Pure. */
export function placeFromHit(h: NominatimHit, width = 800): PlaceDetails | null {
  const lat = Number(h.lat);
  const lng = Number(h.lon);
  const cls = h.category ?? h.class;
  const name = (h.namedetails?.['name:en'] ?? h.name ?? h.namedetails?.name ?? '').trim();
  if (!name || !Number.isFinite(lat) || !Number.isFinite(lng) || !cls || !h.type) return null;
  const x = h.extratags ?? {};
  const tags: Tags = { ...x, [cls]: h.type };
  const category = tagsToCategory(tags);
  if (category === 'other') return null;
  const coords = { lat, lng };
  const commons = commonsFromTags(x);
  const file = commons && /^file:/i.test(commons) ? commons : undefined;
  const wikidata = x.wikidata && /^Q\d+$/.test(x.wikidata) ? x.wikidata : undefined;
  const place: PlaceDetails = {
    placeId: h.osm_type && h.osm_id ? `osm:${h.osm_type}/${h.osm_id}` : `osm:geo:${fnv1a(`${name}|${lat.toFixed(5)}|${lng.toFixed(5)}`).toString(16)}`,
    name,
    address: addressOf(h.address),
    coords,
    category,
    providerTypes: [`${cls}=${h.type}`],
    rating: null,
    ratingCount: null,
    priceLevel: null,
    hours: parseOpeningHours(x.opening_hours),
    visitMinutes: typicalVisitMinutes(tags, category),
    photos: file ? [commonsFileUrl(file, width)] : [],
    indoor: isIndoor(tags),
    mapsUrl: mapsUrlFor({ coords, name }),
    resolved: true,
    source: 'osm',
    popularity: popularityFromImportance(h.importance, !!wikidata),
  };
  if (file) place.photoCredits = [commonsPageUrl(file)];
  const website = x.website ?? x['contact:website'];
  if (website && /^https?:\/\//i.test(website)) place.website = website;
  const phone = x.phone ?? x['contact:phone'];
  if (phone) place.phone = phone;
  if (wikidata) place.wikidata = wikidata;
  if (x.wikipedia && /^[a-z-]{2,12}:.+/i.test(x.wikipedia)) place.wikipedia = x.wikipedia;
  if (commons) place.commons = commons;
  const cc = h.address?.country_code;
  if (cc && /^[A-Za-z]{2}$/.test(cc)) place.countryCode = cc.toUpperCase();
  return place;
}

/** `viewbox` = left,top,right,bottom around a centre, half-width in km (longitude corrected for latitude). */
export function viewbox(c: LatLng, halfKm: number): string {
  const dLat = halfKm / 111.32;
  const dLng = halfKm / (111.32 * Math.max(0.05, Math.cos((c.lat * Math.PI) / 180)));
  const f = (n: number): string => n.toFixed(5);
  return `${f(c.lng - dLng)},${f(c.lat + dLat)},${f(c.lng + dLng)},${f(c.lat - dLat)}`;
}

export function searchUrl(k: Keyword, c: LatLng, radiusKm: number): string {
  const km = Math.min(radiusKm, k.maxKm ?? radiusKm);
  return (
    `${NOMINATIM_SEARCH}?format=jsonv2&bounded=1&limit=${LIMIT}&extratags=1&namedetails=1&addressdetails=1&accept-language=en` +
    `&q=${encodeURIComponent(k.q)}&viewbox=${viewbox(c, km)}`
  );
}

export interface NominatimDeps {
  fetch: typeof fetch;
  cache: KeyValueCache;
  /** Sent as User-Agent when given (servers/tests only; browsers must leave it unset). */
  userAgent?: string | undefined;
}

export interface NominatimNearbyOptions {
  lat: number;
  lng: number;
  radiusM: number;
  /** Only keywords that can deliver one of these (default: all). */
  categories?: readonly Category[] | undefined;
  signal?: AbortSignal | undefined;
  /** Called after every keyword. */
  onBatch?: ((items: PlaceDetails[], keyword: string) => void) | undefined;
  width?: number | undefined;
  /** Test hook. */
  keywords?: readonly Keyword[] | undefined;
}

export interface NominatimResult {
  items: PlaceDetails[];
  /** Requests that were wanted / that failed (a failure does not stop the others). */
  asked: number;
  failed: number;
}

async function searchOnce(deps: NominatimDeps, k: Keyword, c: LatLng, radiusKm: number, signal?: AbortSignal): Promise<NominatimHit[]> {
  const url = searchUrl(k, c, radiusKm);
  const key = `wiki:nom:v1:${k.q}:${coordKey(c.lat, 3)},${coordKey(c.lng, 3)}:${Math.min(radiusKm, k.maxKm ?? radiusKm).toFixed(1)}`;
  return cached(deps.cache, key, TTL, () =>
    throttled(async () => {
      if (signal?.aborted) throw new ProviderError(499, 'aborted', 'Request aborted');
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (deps.userAgent) headers['User-Agent'] = deps.userAgent;
      let res: Response;
      try {
        res = await deps.fetch(url, { headers, ...(signal ? { signal } : {}) });
      } catch {
        if (signal?.aborted) throw new ProviderError(499, 'aborted', 'Request aborted');
        throw new ProviderError(502, 'upstream_error', 'Nominatim is unreachable');
      }
      if (!res.ok) throw new ProviderError(502, 'upstream_error', `Nominatim returned HTTP ${res.status}`);
      let j: unknown;
      try {
        j = await res.json();
      } catch {
        throw new ProviderError(502, 'upstream_error', 'Nominatim returned an invalid response');
      }
      if (!Array.isArray(j)) throw new ProviderError(502, 'upstream_error', 'Nominatim returned an invalid response');
      return j as NominatimHit[];
    }),
  );
}

export async function nominatimNearby(deps: NominatimDeps, o: NominatimNearbyOptions): Promise<NominatimResult> {
  const centre = { lat: o.lat, lng: o.lng };
  const want = o.categories && o.categories.length > 0 ? new Set<Category>(o.categories) : null;
  const keywords = (o.keywords ?? KEYWORDS).filter((k) => !want || k.cats.some((c) => want.has(c))).slice(0, MAX_NOMINATIM_REQUESTS);
  const radiusKm = Math.min(10, o.radiusM / 1000);
  const seen = new Set<string>();
  const items: PlaceDetails[] = [];
  let failed = 0;
  for (const k of keywords) {
    if (o.signal?.aborted) throw new ProviderError(499, 'aborted', 'Request aborted');
    try {
      const hits = await searchOnce(deps, k, centre, radiusKm, o.signal);
      const batch: PlaceDetails[] = [];
      for (const h of hits) {
        const p = placeFromHit(h, o.width ?? 800);
        if (!p || !p.coords || seen.has(p.placeId) || haversineM(centre, p.coords) > o.radiusM + 50) continue;
        if (want && !want.has(p.category)) continue;
        seen.add(p.placeId);
        batch.push(p);
      }
      items.push(...batch);
      o.onBatch?.(batch, k.q);
    } catch (e) {
      if (o.signal?.aborted) throw e;
      failed++;
    }
  }
  if (keywords.length > 0 && failed === keywords.length) throw new ProviderError(502, 'upstream_error', 'Nominatim is unavailable');
  return { items, asked: keywords.length, failed };
}
