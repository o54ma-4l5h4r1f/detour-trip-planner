/**
 * Everyday places that Wikipedia and Wikidata do not list (restaurants, cafés, bakeries, parks, markets ...) from
 * Nominatim's bounded "special phrase" search (`q=restaurant&viewbox=...&bounded=1`), all through the shared
 * 1 request/second queue (geocode.ts `throttled`).
 *
 * One request returns at most 40 hits, so a dense centre needs more:
 *   - PAGING: the next page of a (keyword, area) is requested with `exclude_place_ids=<everything already seen>`;
 *   - TILING: radii above 2 km split the area for the everyday keywords into 2x2 / 3x3 viewboxes so the dense
 *     centre cannot hide the outskirts;
 *   - BUDGET: at most `maxRequests` network requests per query (default 20, about 22 s at 1.1 s apart). Requests are
 *     picked by value: keyword rank first (restaurant, cafe, museum, park ...), tiles centre-out, deeper pages
 *     last, so the most useful answers arrive first and the list grows batch by batch (`onBatch`).
 *   - POLITE: HTTP 429 or three failures in a row end the query; an abort ends it immediately.
 * Verified 2026-12: returns class/type, name and often `extratags` (opening_hours, website, wikidata, wikimedia_commons).
 * Importance is ~0 for ordinary shops and cafés and 0.4-0.6 for landmarks, so popularity is only a mild signal here.
 */
import { mapsUrlFor, haversineM, type Category, type LatLng } from '@detour/shared';
import { cached, fnv1a, HOUR, ProviderError, type KeyValueCache } from '../core';
import { throttled } from '../geocode';
import { parseOpeningHours } from '../osm/openingHours';
import { commonsFileUrl, commonsFromTags, commonsPageUrl } from '../osm/photos';
import { isIndoor, tagsToCategory, typicalVisitMinutes, type Tags } from '../osm/tags';
import type { PlaceDetails } from '../places/types';

export const NOMINATIM_SEARCH = 'https://nominatim.openstreetmap.org/search';
/** Default network requests per Discover query (1.1 s apart: about 22 s). */
export const DEFAULT_NOMINATIM_REQUESTS = 20;
/** Kept for callers of the old constant: it is now the default budget. */
export const MAX_NOMINATIM_REQUESTS = DEFAULT_NOMINATIM_REQUESTS;
/** Pages per (keyword, area): 3 x 40 = 120 hits at most. */
export const MAX_PAGES = 3;
const TTL = 6 * HOUR;
/** Nominatim returns 40 at most per request; a dense city has far more restaurants than that. */
const LIMIT = 40;
/** Above this half-width (km) the everyday keywords search several tiles instead of one big box. */
export const TILE_ABOVE_KM = 2;
const MAX_EXCLUDE = 160;

export interface Keyword {
  q: string;
  /** Categories this keyword can deliver (a Discover query asking for others skips it). */
  cats: readonly Category[];
  /** Dense everyday keyword: searched per tile when the radius is above `TILE_ABOVE_KM`. */
  tile?: boolean;
}
/** Most valuable first. */
export const KEYWORDS: readonly Keyword[] = [
  { q: 'restaurant', cats: ['food'], tile: true },
  { q: 'cafe', cats: ['cafe'], tile: true },
  { q: 'museum', cats: ['culture'] },
  { q: 'park', cats: ['nature'] },
  { q: 'supermarket', cats: ['shopping'], tile: true },
  { q: 'bakery', cats: ['cafe'], tile: true },
  { q: 'bar', cats: ['food'], tile: true },
  { q: 'market', cats: ['shopping'] },
  { q: 'fast food', cats: ['food'], tile: true },
  { q: 'attraction', cats: ['culture'] },
  { q: 'viewpoint', cats: ['viewpoint'] },
  { q: 'mall', cats: ['shopping'] },
  { q: 'gallery', cats: ['culture'] },
  { q: 'theatre', cats: ['culture'] },
  { q: 'garden', cats: ['nature'] },
  { q: 'beach', cats: ['water'] },
  { q: 'bookshop', cats: ['shopping'], tile: true },
  { q: 'pub', cats: ['food'], tile: true },
  { q: 'cinema', cats: ['culture', 'activity'] },
  { q: 'zoo', cats: ['activity'] },
  { q: 'spa', cats: ['activity'] },
];

export interface NominatimHit {
  place_id?: number;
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
  // spas are not in the OSM category table; they are an activity here
  if (cls === 'leisure' && h.type === 'spa') tags.sport = 'spa';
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


export interface Tile {
  centre: LatLng;
  /** Half-width of the square viewbox, km. */
  halfKm: number;
}

const offsetKm = (c: LatLng, eastKm: number, northKm: number): LatLng => ({
  lat: c.lat + northKm / 111.32,
  lng: c.lng + eastKm / (111.32 * Math.max(0.05, Math.cos((c.lat * Math.PI) / 180))),
});

/**
 * Viewboxes covering the search circle, centre first. Up to `TILE_ABOVE_KM`: one box. Above: 2x2 (to 6 km) or 3x3
 * (beyond), each half-width `radius / n`, so no tile spans more than a district and the 40-hit cap bites per tile.
 */
export function tilesFor(centre: LatLng, radiusKm: number): Tile[] {
  if (radiusKm <= TILE_ABOVE_KM) return [{ centre, halfKm: radiusKm }];
  const n = radiusKm <= 6 ? 2 : 3;
  const half = radiusKm / n;
  const idx = n === 2 ? [-0.5, 0.5] : [-1, 0, 1];
  const step = n === 2 ? radiusKm : 2 * half;
  const tiles: Tile[] = [];
  for (const dy of idx) for (const dx of idx) tiles.push({ centre: offsetKm(centre, dx * step, dy * step), halfKm: half });
  const d = (t: Tile): number => Math.hypot(t.centre.lat - centre.lat, (t.centre.lng - centre.lng) * Math.cos((centre.lat * Math.PI) / 180));
  return tiles.sort((a, b) => d(a) - d(b));
}

export function searchUrl(k: Keyword, box: string, exclude: readonly number[] = []): string {
  return (
    `${NOMINATIM_SEARCH}?format=jsonv2&bounded=1&limit=${LIMIT}&extratags=1&namedetails=1&addressdetails=1&accept-language=en` +
    `&q=${encodeURIComponent(k.q)}&viewbox=${box}` +
    (exclude.length > 0 ? `&exclude_place_ids=${exclude.slice(-MAX_EXCLUDE).join(',')}` : '')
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
  /** Only keywords that can deliver one of these (default: all), the first-listed categories first. */
  categories?: readonly Category[] | undefined;
  signal?: AbortSignal | undefined;
  /** Called after every request that delivered new places. */
  onBatch?: ((items: PlaceDetails[], keyword: string) => void) | undefined;
  width?: number | undefined;
  /** Network requests (cache hits are free) for the whole query. Default `DEFAULT_NOMINATIM_REQUESTS`. */
  maxRequests?: number | undefined;
  /** Stop starting requests this many ms after the call began (the caller's wall clock minus a safety margin). */
  deadlineMs?: number | undefined;
  /** Pages per keyword and tile. Default `MAX_PAGES`. */
  maxPages?: number | undefined;
  /** Test hook. */
  keywords?: readonly Keyword[] | undefined;
}

export interface NominatimResult {
  items: PlaceDetails[];
  /** Requests that were wanted (network + cache) / that failed (a failure does not stop the others). */
  asked: number;
  failed: number;
  /** Requests that really went to the server. */
  requests: number;
  /** The server said 429: the query stopped early. */
  rateLimited: boolean;
  /** The deadline ended the query before the budget or the keywords did. */
  deadlineHit: boolean;
}

async function searchOnce(
  deps: NominatimDeps,
  url: string,
  key: string,
  signal: AbortSignal | undefined,
  onNetwork: () => void,
): Promise<NominatimHit[]> {
  return cached(deps.cache, key, TTL, () =>
    throttled(async () => {
      if (signal?.aborted) throw new ProviderError(499, 'aborted', 'Request aborted');
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (deps.userAgent) headers['User-Agent'] = deps.userAgent;
      let res: Response;
      onNetwork();
      try {
        res = await deps.fetch(url, { headers, ...(signal ? { signal } : {}) });
      } catch {
        if (signal?.aborted) throw new ProviderError(499, 'aborted', 'Request aborted');
        throw new ProviderError(502, 'upstream_error', 'Nominatim is unreachable');
      }
      if (res.status === 429) throw new ProviderError(429, 'rate_limited', 'Nominatim asked us to slow down');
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

interface Area {
  k: Keyword;
  kRank: number;
  tile: Tile;
  tIdx: number;
  box: string;
  nextPage: number;
  exclude: number[];
}

export async function nominatimNearby(deps: NominatimDeps, o: NominatimNearbyOptions): Promise<NominatimResult> {
  const centre = { lat: o.lat, lng: o.lng };
  const want = o.categories && o.categories.length > 0 ? new Set<Category>(o.categories) : null;
  const catRank = (k: Keyword): number => (o.categories && o.categories.length > 0 ? Math.min(...k.cats.map((c) => { const i = o.categories!.indexOf(c); return i < 0 ? 99 : i; })) : 0);
  // value order of the table, nudged by the order in which the caller listed the categories
  const keywords = (o.keywords ?? KEYWORDS)
    .filter((k) => !want || k.cats.some((c) => want.has(c)))
    .map((k, i) => ({ k, key: i + 2 * catRank(k) }))
    .sort((a, b) => a.key - b.key)
    .map((x) => x.k);
  const radiusKm = Math.min(10, o.radiusM / 1000);
  const tiles = tilesFor(centre, radiusKm);
  const maxRequests = Math.max(1, Math.round(o.maxRequests ?? DEFAULT_NOMINATIM_REQUESTS));
  const maxPages = Math.max(1, Math.round(o.maxPages ?? MAX_PAGES));

  const areas: Area[] = [];
  keywords.forEach((k, kRank) => {
    const own = k.tile ? tiles : [{ centre, halfKm: radiusKm }];
    own.forEach((tile, tIdx) => areas.push({ k, kRank, tile, tIdx, box: viewbox(tile.centre, tile.halfKm), nextPage: 0, exclude: [] }));
  });
  /** Lower = more valuable: keyword rank, then deeper pages (+2.5 each), then tiles further from the centre. */
  const cost = (a: Area): number => a.kRank + 2.5 * a.nextPage + 0.5 * a.tIdx;
  const eligible = new Set(areas);

  const seen = new Set<string>();
  const items: PlaceDetails[] = [];
  let failed = 0;
  let asked = 0;
  let requests = 0;
  let streak = 0;
  let rateLimited = false;
  let deadlineHit = false;
  const t0 = Date.now();

  while (requests < maxRequests && eligible.size > 0 && !rateLimited && streak < 3) {
    if (o.signal?.aborted) throw new ProviderError(499, 'aborted', 'Request aborted');
    if (o.deadlineMs !== undefined && Date.now() - t0 > o.deadlineMs) {
      deadlineHit = true;
      break;
    }
    let next: Area | undefined;
    for (const a of eligible) if (!next || cost(a) < cost(next)) next = a;
    if (!next) break;
    const a = next;
    asked++;
    try {
      const url = searchUrl(a.k, a.box, a.exclude);
      const key = `wiki:nom:v2:${a.k.q}:${a.box}:${a.nextPage}:${fnv1a(a.exclude.join(',')).toString(16)}`;
      const hits = await searchOnce(deps, url, key, o.signal, () => requests++);
      streak = 0;
      for (const h of hits) if (typeof h.place_id === 'number') a.exclude.push(h.place_id);
      a.nextPage++;
      if (hits.length < LIMIT || a.nextPage >= maxPages) eligible.delete(a);
      const batch: PlaceDetails[] = [];
      for (const h of hits) {
        const p = placeFromHit(h, o.width ?? 800);
        if (!p || !p.coords || seen.has(p.placeId) || haversineM(centre, p.coords) > o.radiusM + 50) continue;
        if (want && !want.has(p.category)) continue;
        seen.add(p.placeId);
        batch.push(p);
      }
      items.push(...batch);
      if (batch.length > 0 || a.nextPage === 1) o.onBatch?.(batch, a.k.q);
    } catch (e) {
      if (o.signal?.aborted) throw e;
      failed++;
      streak++;
      eligible.delete(a); // do not hammer the same area
      if (e instanceof ProviderError && e.status === 429) rateLimited = true;
    }
  }
  if (asked > 0 && failed === asked) throw new ProviderError(502, 'upstream_error', 'Nominatim is unavailable');
  return { items, asked, failed, requests, rateLimited, deadlineHit };
}
