/**
 * Wikipedia GeoSearch: the FAST first paint (about 1-2 s). One request returns up to 50 pages within 10 km with
 * coordinates, a short description, a thumbnail and the Wikidata id. Category is only inferred provisionally from
 * the description (classes.ts); pages that look like events, people, former states ... or have no Wikidata id are
 * dropped. Wikidata replaces these entries as soon as it answers.
 */
import { mapsUrlFor } from '@detour/shared';
import { cached, coordKey, HOUR, ProviderError } from '../core';
import type { PlaceDetails } from '../places/types';
import { pickFromDescription } from './classes';
import { photoFromThumbnail } from './images';
import type { WikidataDeps } from './wikidataNearby';

export const MAX_WIKIPEDIA_RADIUS_M = 10_000;
const TTL = 6 * HOUR;
/** Provisional popularity: nothing is known about notability yet beyond "has an article" (+ a thumbnail). */
const BASE_POPULARITY = 25;

interface GeoPage {
  title?: string;
  coordinates?: { lat?: number; lon?: number }[];
  thumbnail?: { source?: string };
  description?: string;
  pageprops?: { wikibase_item?: string };
}
export interface GeoSearchJson {
  query?: { pages?: Record<string, GeoPage> };
}

export function geoSearchUrl(lang: string, lat: number, lng: number, radiusM: number, limit = 50): string {
  const r = Math.max(10, Math.min(MAX_WIKIPEDIA_RADIUS_M, Math.round(radiusM)));
  return (
    `https://${lang}.wikipedia.org/w/api.php?action=query&format=json&formatversion=2&origin=*&generator=geosearch` +
    `&ggscoord=${coordKey(lat, 5)}|${coordKey(lng, 5)}&ggsradius=${r}&ggslimit=${limit}` +
    '&prop=coordinates|pageimages|description|pageprops&piprop=thumbnail&pithumbsize=400&ppprop=wikibase_item&colimit=50'
  );
}

/** Title without a trailing disambiguator: "Galata (tower)" -> "Galata". */
const cleanTitle = (t: string): string => t.replace(/\s*\([^)]*\)\s*$/, '').trim() || t;

/** GeoSearch JSON (formatversion 2: `pages` is an array; v1: an object) -> provisional places. Pure. */
export function parseGeoSearch(json: GeoSearchJson | { query?: { pages?: GeoPage[] } }, lang = 'en', width = 800): PlaceDetails[] {
  const raw = json.query?.pages as Record<string, GeoPage> | GeoPage[] | undefined;
  const pages: GeoPage[] = Array.isArray(raw) ? raw : Object.values(raw ?? {});
  const out: PlaceDetails[] = [];
  for (const p of pages) {
    const qid = p.pageprops?.wikibase_item;
    const c = p.coordinates?.[0];
    if (!p.title || !qid || !/^Q\d+$/.test(qid) || typeof c?.lat !== 'number' || typeof c.lon !== 'number') continue;
    const pick = pickFromDescription(p.description);
    if (!pick) continue;
    const photo = p.thumbnail?.source ? photoFromThumbnail(p.thumbnail.source, lang, width) : null;
    const coords = { lat: c.lat, lng: c.lon };
    const name = cleanTitle(p.title);
    out.push({
      placeId: `wd:${qid}`,
      name,
      address: '',
      coords,
      category: pick.category,
      providerTypes: pick.providerTypes,
      rating: null,
      ratingCount: null,
      priceLevel: null,
      hours: null,
      visitMinutes: pick.visitMinutes,
      photos: photo ? [photo.url] : [],
      photoCredits: photo ? [photo.credit] : [],
      indoor: pick.indoor,
      mapsUrl: mapsUrlFor({ coords, name }),
      resolved: true,
      source: 'wikipedia',
      wikidata: qid,
      wikipedia: `${lang}:${p.title}`,
      popularity: BASE_POPULARITY + (photo ? 5 : 0),
    });
  }
  return out;
}

export interface WikipediaNearbyOptions {
  lat: number;
  lng: number;
  radiusM: number;
  lang?: string | undefined;
  signal?: AbortSignal | undefined;
  width?: number | undefined;
}

export function wikipediaNearby(deps: WikidataDeps, o: WikipediaNearbyOptions): Promise<PlaceDetails[]> {
  const lang = o.lang ?? 'en';
  const radius = Math.min(MAX_WIKIPEDIA_RADIUS_M, o.radiusM);
  const key = `wiki:wp:v1:${lang}:${coordKey(o.lat, 3)},${coordKey(o.lng, 3)}:${Math.round(radius / 100)}`;
  return cached(deps.cache, key, TTL, async () => {
    let res: Response;
    try {
      res = await deps.fetch(geoSearchUrl(lang, o.lat, o.lng, radius), {
        headers: { Accept: 'application/json', ...deps.headers },
        ...(o.signal ? { signal: o.signal } : {}),
      });
    } catch {
      if (o.signal?.aborted) throw new ProviderError(499, 'aborted', 'Request aborted');
      throw new ProviderError(502, 'upstream_error', 'Wikipedia is unreachable');
    }
    if (!res.ok) throw new ProviderError(502, 'upstream_error', `Wikipedia returned HTTP ${res.status}`);
    let json: GeoSearchJson & { error?: unknown };
    try {
      json = (await res.json()) as typeof json;
    } catch {
      throw new ProviderError(502, 'upstream_error', 'Wikipedia returned an invalid response');
    }
    if (json.error) throw new ProviderError(502, 'upstream_error', 'Wikipedia returned an error');
    return parseGeoSearch(json, lang, o.width ?? 800);
  });
}
