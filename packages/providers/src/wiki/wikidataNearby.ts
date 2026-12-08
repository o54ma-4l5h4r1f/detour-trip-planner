/**
 * Notable places around a point from the Wikidata SPARQL endpoint (keyless, CORS `*`): label, coordinates, class,
 * sitelink count, image (P18), website (P856) and Commons category (P373).
 *
 * Speed (measured 2026-12 from a residential line, dense city centres, 5 km): `SERVICE wikibase:around` with a plain
 * `wdt:P31` and a sitelink floor answers in 1-6 s; the transitive `P31/P279*` membership in root classes took
 * 15-40 s, so classes are mapped with a static table (classes.ts). Without a sitelink floor the same query returns
 * thousands of rows. Two parallel "tiers" therefore split the notability range: famous places (>= 10 links, a
 * second or two) arrive first, the long tail (5..9 links; 3..4 were measured at 10-25 s in Istanbul and dropped) follows.
 */
import { mapsUrlFor, type LatLng } from '@detour/shared';
import { cached, coordKey, HOUR, ProviderError, type KeyValueCache } from '../core';
import type { PlaceDetails } from '../places/types';
import { pickClass } from './classes';
import { photoFromP18 } from './images';
import { popularityFromSitelinks } from './popularity';

export const SPARQL_ENDPOINT = 'https://query.wikidata.org/sparql';
export const MAX_WIKIDATA_RADIUS_KM = 15;
const TTL = 6 * HOUR;
const MAX_PHOTOS_PER_ITEM = 3;

export interface Tier {
  minLinks: number;
  /** Exclusive upper bound. */
  maxLinks?: number;
  limit: number;
}
/** Famous first; the long tail narrows for big radii so the answer stays small. */
export function tiersFor(radiusKm: number): Tier[] {
  return [
    { minLinks: 10, limit: 1500 },
    { minLinks: radiusKm > 8 ? 6 : 5, maxLinks: 10, limit: 3000 },
  ];
}

export interface SparqlOptions {
  lat: number;
  lng: number;
  radiusKm: number;
  minLinks: number;
  maxLinks?: number | undefined;
  limit: number;
  /** Preferred label language; the others are fallbacks so no item is left unnamed. */
  lang?: string | undefined;
}

export function buildSparql(o: SparqlOptions): string {
  const lang = o.lang ?? 'en';
  const langs = [...new Set([lang, 'mul', '[AUTO_LANGUAGE]', 'en', 'es', 'fr', 'de', 'it', 'pt', 'ru', 'ar', 'tr', 'zh', 'ja'])].join(',');
  const radius = Math.min(MAX_WIKIDATA_RADIUS_KM, Math.max(0.1, o.radiusKm));
  const upper = o.maxLinks !== undefined ? ` && ?links < ${Math.round(o.maxLinks)}` : '';
  return `SELECT ?item ?itemLabel ?loc ?links ?img ?site ?commons ?cls ?clsLabel WHERE {
  SERVICE wikibase:around { ?item wdt:P625 ?loc . bd:serviceParam wikibase:center "Point(${coordKey(o.lng, 5)} ${coordKey(o.lat, 5)})"^^geo:wktLiteral ; wikibase:radius "${radius.toFixed(2)}" }
  ?item wdt:P31 ?cls ; wikibase:sitelinks ?links .
  FILTER(?links >= ${Math.round(o.minLinks)}${upper})
  OPTIONAL { ?item wdt:P18 ?img }
  OPTIONAL { ?item wdt:P856 ?site }
  OPTIONAL { ?item wdt:P373 ?commons }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "${langs}" }
} LIMIT ${Math.round(o.limit)}`;
}

type Binding = Record<string, { value: string } | undefined>;
export interface SparqlJson {
  results?: { bindings?: Binding[] };
}

export interface WikidataResult {
  items: PlaceDetails[];
  /** QIDs that came back but are not places (class not in the table): Wikipedia pages with these ids are junk too. */
  rejected: string[];
}

const qidOf = (uri: string): string => uri.slice(uri.lastIndexOf('/') + 1);
const parsePoint = (wkt: string | undefined): LatLng | null => {
  const m = wkt ? /Point\(\s*(-?[\d.eE+-]+)\s+(-?[\d.eE+-]+)\s*\)/.exec(wkt) : null;
  if (!m) return null;
  const lng = Number(m[1]);
  const lat = Number(m[2]);
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
};

interface Acc {
  qid: string;
  label: string;
  coords: LatLng;
  links: number;
  imgs: Set<string>;
  site?: string;
  commons?: string;
  classes: Map<string, string | undefined>;
}

/** SPARQL JSON -> places. Pure. `width` is the photo width placed in the URLs. */
export function parseSparql(json: SparqlJson, width = 800): WikidataResult {
  const byQid = new Map<string, Acc>();
  for (const b of json.results?.bindings ?? []) {
    const uri = b.item?.value;
    if (!uri) continue;
    const qid = qidOf(uri);
    if (!/^Q\d+$/.test(qid)) continue;
    let a = byQid.get(qid);
    if (!a) {
      const coords = parsePoint(b.loc?.value);
      const label = b.itemLabel?.value ?? '';
      if (!coords) continue;
      a = { qid, label, coords, links: Number(b.links?.value ?? 0) || 0, imgs: new Set(), classes: new Map() };
      byQid.set(qid, a);
    }
    if (b.img?.value) a.imgs.add(b.img.value);
    if (b.site?.value && !a.site) a.site = b.site.value;
    if (b.commons?.value && !a.commons) a.commons = b.commons.value;
    if (b.cls?.value) a.classes.set(qidOf(b.cls.value), b.clsLabel?.value);
  }
  const items: PlaceDetails[] = [];
  const rejected: string[] = [];
  for (const a of byQid.values()) {
    const pick = pickClass([...a.classes.entries()], a.links);
    // an item the label service could not name ("Q123") is of no use in a list
    if (!pick || !a.label || /^Q\d+$/.test(a.label)) {
      rejected.push(a.qid);
      continue;
    }
    const photos = [...a.imgs].flatMap((u) => photoFromP18(u, width) ?? []).slice(0, MAX_PHOTOS_PER_ITEM);
    const place: PlaceDetails = {
      placeId: `wd:${a.qid}`,
      name: a.label,
      address: '',
      coords: a.coords,
      category: pick.category,
      providerTypes: pick.providerTypes,
      rating: null,
      ratingCount: null,
      priceLevel: null,
      hours: null,
      visitMinutes: pick.visitMinutes,
      photos: photos.map((p) => p.url),
      photoCredits: photos.map((p) => p.credit),
      indoor: pick.indoor,
      mapsUrl: mapsUrlFor({ coords: a.coords, name: a.label }),
      resolved: true,
      source: 'wikidata',
      wikidata: a.qid,
      popularity: popularityFromSitelinks(a.links, photos.length > 0),
    };
    if (a.site && /^https?:\/\//i.test(a.site)) place.website = a.site;
    if (a.commons) place.commons = `Category:${a.commons}`;
    items.push(place);
  }
  return { items, rejected };
}

export interface WikidataDeps {
  fetch: typeof fetch;
  cache: KeyValueCache;
  /** e.g. a User-Agent when running in Node (browsers set their own and must not pass one). */
  headers?: Record<string, string> | undefined;
}

export interface WikidataNearbyOptions {
  lat: number;
  lng: number;
  radiusM: number;
  lang?: string | undefined;
  signal?: AbortSignal | undefined;
  width?: number | undefined;
  /** Called with each tier as it arrives (famous first). */
  onTier?: ((r: WikidataResult, tier: number) => void) | undefined;
  /** Test hook: override the tiers. */
  tiers?: Tier[] | undefined;
}

async function runTier(deps: WikidataDeps, o: WikidataNearbyOptions, t: Tier): Promise<WikidataResult> {
  const radiusKm = Math.min(MAX_WIKIDATA_RADIUS_KM, o.radiusM / 1000);
  const query = buildSparql({ lat: o.lat, lng: o.lng, radiusKm, minLinks: t.minLinks, maxLinks: t.maxLinks, limit: t.limit, lang: o.lang });
  const key = `wiki:wd:v1:${coordKey(o.lat, 3)},${coordKey(o.lng, 3)}:${radiusKm.toFixed(1)}:${t.minLinks}-${t.maxLinks ?? ''}:${o.lang ?? 'en'}`;
  return cached(deps.cache, key, TTL, async () => {
    let res: Response;
    try {
      res = await deps.fetch(`${SPARQL_ENDPOINT}?format=json&query=${encodeURIComponent(query)}`, {
        headers: { Accept: 'application/sparql-results+json', ...deps.headers },
        ...(o.signal ? { signal: o.signal } : {}),
      });
    } catch {
      if (o.signal?.aborted) throw new ProviderError(499, 'aborted', 'Request aborted');
      throw new ProviderError(502, 'upstream_error', 'Wikidata is unreachable');
    }
    if (!res.ok) throw new ProviderError(502, 'upstream_error', `Wikidata returned HTTP ${res.status}`);
    let json: SparqlJson;
    try {
      json = (await res.json()) as SparqlJson;
    } catch {
      throw new ProviderError(502, 'upstream_error', 'Wikidata returned an invalid response');
    }
    if (!json.results || !Array.isArray(json.results.bindings)) throw new ProviderError(502, 'upstream_error', 'Wikidata returned an invalid response');
    return parseSparql(json, o.width ?? 800);
  });
}

/**
 * All tiers in parallel. Resolves when every tier has settled; rejects only when ALL failed (a failed long-tail
 * tier after a successful famous tier is a partial result: `failed` > 0).
 */
export async function wikidataNearby(deps: WikidataDeps, o: WikidataNearbyOptions): Promise<WikidataResult & { failed: number }> {
  const tiers = o.tiers ?? tiersFor(o.radiusM / 1000);
  const results = await Promise.allSettled(
    tiers.map(async (t, i) => {
      const r = await runTier(deps, o, t);
      o.onTier?.(r, i);
      return r;
    }),
  );
  const ok = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
  const failed = results.length - ok.length;
  if (ok.length === 0) {
    const e = results.find((r): r is PromiseRejectedResult => r.status === 'rejected')?.reason;
    throw e instanceof Error ? e : new ProviderError(502, 'upstream_error', 'Wikidata is unavailable');
  }
  const seen = new Set<string>();
  const items = ok.flatMap((r) => r.items).filter((p) => (seen.has(p.placeId) ? false : (seen.add(p.placeId), true)));
  return { items, rejected: ok.flatMap((r) => r.rejected), failed };
}
