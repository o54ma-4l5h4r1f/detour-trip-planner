/**
 * Photos and facts for SAVED places without Overpass: a keyless path through Wikidata, Wikipedia and Nominatim.
 *
 * Input: `{ name, lat, lng }` (Google-Maps-style names: "Hagia Sophia Grand Mosque", "Topkapi Palace Museum", local
 * script). Output: PlaceDetails with a Commons photo (+ credit page), category, wikidata/wikipedia ids, website,
 * popularity, visit minutes and (only from OSM) opening hours. Hours are NEVER guessed: `hours` is null when unknown.
 *
 * Order of work for a batch, cheapest and most productive first (every step only sees the places still unmatched):
 *   1. Wikidata SPARQL, ONE `wikibase:around` query per cluster of refs within ~1.2 km (a union of several `around`
 *      services timed out at 45 s, a single one answers in 1-3 s): items with a P31 class and >= 1 sitelink, labels
 *      in en + the local language(s), P18 image, P373 commons category, P856 website. Matched LOCALLY (<= 400 m,
 *      name similarity from osm/match.ts, confident at score >= 0.6).
 *   2. `wbgetentities` (50 ids per request) for the nearby candidates that did not match by label (altLabels in
 *      several languages: "Blue Mosque" = "Sultan Ahmed Mosque") and for sitelink titles of the matched ones.
 *   3. Wikipedia GeoSearch (400 m, with page image, description, redirects) in `en` then in the local language, per
 *      still-unmatched place; matched by title and redirect titles.
 *   4. Nominatim `reverse` (zoom 18, extratags + namedetails) for the rest, accepted ONLY when the returned object's
 *      name matches; gives category, opening_hours, website and sometimes a Wikidata id.
 *   5. ONE SPARQL `VALUES` query turns the Wikidata ids found in 3 and 4 into class / image / website.
 *   6. On request (`photos`), one Commons `categorymembers` call per place adds gallery images (<= 5 in all).
 * Requests (fair use): SPARQL = ceil(clusters), entities <= ceil(ids/50), Wikipedia <= 2 per unmatched place,
 * Nominatim <= `maxNominatim` (default 40, shared 1 req/s queue), enrichment <= 2, gallery <= 1 per place.
 */
import { DEFAULT_VISIT_MIN, haversineM, mapsUrlFor, type LatLng } from '@detour/shared';
import { cached, coordKey, DAY, fnv1a, HOUR, ProviderError, type KeyValueCache } from '../core';
import { throttled } from '../geocode';
import { foldText, MATCH_MIN_NAME, MATCH_MIN_SCORE, nameSimilarity, nameVariants } from '../osm/match';
import { parseOpeningHours } from '../osm/openingHours';
import { popularityFromTags } from '../osm/OsmPlacesProvider';
import { commonsFileUrl, commonsFromTags, commonsPageUrl } from '../osm/photos';
import { decisiveTags, isIndoor, tagsToCategory, typicalVisitMinutes, type Tags } from '../osm/tags';
import type { PlaceDetails, PlaceRef } from '../places/types';
import { pickClass, pickFromDescription } from './classes';
import { commonsFileFromUrl, photoFromP18, photoFromThumbnail, type WikiPhoto } from './images';
import type { NominatimHit } from './nominatimNearby';
import { popularityFromSitelinks } from './popularity';

export const SPARQL_ENDPOINT = 'https://query.wikidata.org/sparql';
const WIKIDATA_API = 'https://www.wikidata.org/w/api.php';
const COMMONS_API = 'https://commons.wikimedia.org/w/api.php';
const NOMINATIM_REVERSE = 'https://nominatim.openstreetmap.org/reverse';
const NOMINATIM_SEARCH = 'https://nominatim.openstreetmap.org/search';
/** A saved place and a Wikidata item / article closer than this can be the same place. */
export const WIKI_MATCH_RADIUS_M = 400;
export const DEFAULT_MAX_NOMINATIM = 40;
const MAX_PHOTOS = 5;
const CLUSTER_KM = 1.2;
const CLUSTER_MAX = 12;
const TTL_FOUND = 7 * DAY;
const TTL_MISSING = 12 * HOUR;
const REQUEST_TIMEOUT_MS = 20_000;
const GALLERY_GAP_MS = 300;

// ───────────── types ─────────────

export type DetailsPath =
  | 'cache'
  | 'wikidata-sparql'
  | 'wikidata-entities'
  | 'wikipedia-geosearch'
  | 'nominatim-reverse'
  | 'wikidata-id'
  | 'commons-gallery'
  | 'nominatim-search'
  | 'overpass';

export interface DetailsReport {
  /** Where the answer came from; `none` = no source knew this place. */
  source: NonNullable<PlaceDetails['source']> | 'none';
  /** Every path that was attempted for this place, in order. */
  tried: DetailsPath[];
  /** 0..1, same scale as `matchConfidence` (confident >= 0.6). */
  confidence: number;
}

export interface DetailsUpdate {
  /** Index into the `refs` array. */
  index: number;
  place: PlaceDetails | null;
  report: DetailsReport;
  /** False while later paths may still improve it (a provisional answer streamed early). */
  final: boolean;
}

export interface WikiDetailsDeps {
  fetch: typeof fetch;
  cache: KeyValueCache;
  /** Extra headers for Wikimedia (User-Agent in Node; never in browsers). */
  headers?: Record<string, string> | undefined;
  /** Sent as User-Agent to Nominatim in Node (never in browsers). */
  userAgent?: string | undefined;
}

export interface WikiDetailsOptions {
  signal?: AbortSignal | undefined;
  /** Also fetch gallery images from the Commons category (one request per place). Default false. */
  photos?: boolean | undefined;
  /** Photo width placed in the URLs (default 800). */
  width?: number | undefined;
  /** Nominatim reverse requests allowed for this batch (default 40; 0 disables the path). */
  maxNominatim?: number | undefined;
  /** Called as each place resolves (and again if a later path improves it). */
  onPlace?: ((u: DetailsUpdate) => void) | undefined;
  /** Called once per place when it is final. */
  onProgress?: ((done: number, total: number) => void) | undefined;
}

export interface WikiDetailsResult {
  places: (PlaceDetails | null)[];
  reports: DetailsReport[];
  /** Network requests by service, for fair-use accounting. */
  requests: { sparql: number; wikidataApi: number; wikipedia: number; nominatim: number; commons: number };
  /** Network requests that succeeded / failed (cache hits excluded). */
  ok: number;
  failed: number;
  /** Short messages of the failed requests (diagnostics only). */
  errors: string[];
}

export interface WikiRef {
  name: string;
  lat: number;
  lng: number;
  countryCode?: string | undefined;
}

// ───────────── languages ─────────────

/** Main language(s) per ISO 3166-1 alpha-2 for the common travel destinations; anything else = English only. */
const COUNTRY_LANGS: Record<string, readonly string[]> = {
  TR: ['tr'], FR: ['fr'], DE: ['de'], AT: ['de'], CH: ['de', 'fr', 'it'], IT: ['it'], ES: ['es'], PT: ['pt'], NL: ['nl'], BE: ['nl', 'fr'],
  GR: ['el'], RU: ['ru'], UA: ['uk', 'ru'], PL: ['pl'], CZ: ['cs'], HU: ['hu'], RO: ['ro'], BG: ['bg'], HR: ['hr'], RS: ['sr'],
  SE: ['sv'], NO: ['no'], DK: ['da'], FI: ['fi'], IS: ['is'], JP: ['ja'], CN: ['zh'], TW: ['zh'], HK: ['zh'], KR: ['ko'],
  TH: ['th'], VN: ['vi'], ID: ['id'], MY: ['ms'], IN: ['hi'], EG: ['ar'], MA: ['ar', 'fr'], TN: ['ar', 'fr'], DZ: ['ar', 'fr'],
  SA: ['ar'], AE: ['ar'], JO: ['ar'], LB: ['ar'], QA: ['ar'], IL: ['he'], IR: ['fa'], MX: ['es'], AR: ['es'], CL: ['es'],
  CO: ['es'], PE: ['es'], BR: ['pt'], GE: ['ka'], AM: ['hy'],
};

const SCRIPT_LANGS: ReadonlyArray<readonly [RegExp, readonly string[]]> = [
  [/\p{Script=Arabic}/u, ['ar', 'fa']],
  [/\p{Script=Cyrillic}/u, ['ru', 'uk']],
  [/\p{Script=Greek}/u, ['el']],
  [/\p{Script=Hebrew}/u, ['he']],
  [/\p{Script=Thai}/u, ['th']],
  [/\p{Script=Hangul}/u, ['ko']],
  [/[\p{Script=Hiragana}\p{Script=Katakana}]/u, ['ja']],
  [/\p{Script=Han}/u, ['zh', 'ja']],
  [/\p{Script=Devanagari}/u, ['hi']],
  [/\p{Script=Georgian}/u, ['ka']],
  [/\p{Script=Armenian}/u, ['hy']],
];

/** `en` first, then the country's main language(s), then languages implied by the script of the name. */
export function languagesFor(ref: { name: string; countryCode?: string | undefined }): string[] {
  const out = ['en'];
  const add = (l: string): void => {
    if (!out.includes(l)) out.push(l);
  };
  for (const l of COUNTRY_LANGS[(ref.countryCode ?? '').toUpperCase()] ?? []) add(l);
  for (const [re, ls] of SCRIPT_LANGS) if (re.test(ref.name)) for (const l of ls) add(l);
  return out;
}

// ───────────── name matching ─────────────

/** Crude phonetic folding so transliterations meet ("Mohammed"/"Muhammad", "Ayasofya"/"Aya Sophia" stay apart). */
const phonetic = (s: string): string =>
  foldText(s)
    .replace(/ph/g, 'f')
    .replace(/kh/g, 'h')
    .replace(/gh/g, 'g')
    .replace(/ck/g, 'k')
    .replace(/q/g, 'k')
    .replace(/w/g, 'v')
    .replace(/ou/g, 'u')
    .replace(/oo/g, 'u')
    .replace(/ee/g, 'i')
    .replace(/y/g, 'i')
    .replace(/o/g, 'u')
    .replace(/(.)\1+/g, '$1');

/** Variants of a saved name worth comparing: whole, before the first comma, and before " - " / " | ". */
function wantedVariants(name: string): string[] {
  const out = new Set<string>();
  for (const v of nameVariants(name)) {
    out.add(v);
    for (const part of v.split(/\s+[-–—|]\s+/)) if (part.trim()) out.add(part.trim());
  }
  return [...out];
}

/** Best similarity (0..1) of any variant of `wanted` against any of `names` (case, diacritics, transliteration, token subsets). */
export function wikiNameScore(wanted: string | readonly string[], names: readonly string[]): number {
  const wants = typeof wanted === 'string' ? wantedVariants(wanted) : [...wanted];
  let best = 0;
  for (const w of wants) {
    const pw = phonetic(w);
    for (const n of names) {
      if (!n) continue;
      const s = nameSimilarity(w, n);
      best = Math.max(best, s, 0.95 * nameSimilarity(pw, phonetic(n)));
      if (best >= 1) return 1;
    }
  }
  return best;
}

export interface Scored<T> {
  item: T;
  nameScore: number;
  distanceM: number;
  /** 0.75 name + 0.25 proximity (+ <= 0.03 notability tie-break), like osm/match.ts `pickBest`. */
  score: number;
}

/** Best candidate within `maxM` whose name matches; null when none is confident. Pure. */
export function pickWikiMatch<T>(
  wanted: string,
  at: LatLng,
  candidates: readonly T[],
  get: (c: T) => { names: readonly string[]; coords: LatLng; links?: number },
  maxM = WIKI_MATCH_RADIUS_M,
): Scored<T> | null {
  const variants = wantedVariants(wanted);
  let best: Scored<T> | null = null;
  for (const item of candidates) {
    const g = get(item);
    const d = haversineM(at, g.coords);
    if (d > maxM) continue;
    const nameScore = wikiNameScore(variants, g.names);
    if (nameScore < MATCH_MIN_NAME) continue;
    const score = Math.min(1, 0.75 * nameScore + 0.25 * Math.max(0, 1 - d / maxM) + Math.min(g.links ?? 0, 50) / 50 * 0.03);
    if (!best || score > best.score) best = { item, nameScore, distanceM: d, score };
  }
  // a shared single word among longer names ("Hagia Irene" vs "Hagia Sophia") is not enough: require a clear name match
  return best && best.nameScore >= 0.6 && best.score >= MATCH_MIN_SCORE ? best : null;
}

// ───────────── transport ─────────────

const aborted = (): ProviderError => new ProviderError(499, 'aborted', 'Request aborted');

/** Child signal that also fires after `ms` (so one stuck request cannot hold a batch). */
function limited(parent: AbortSignal | undefined, ms: number): { signal: AbortSignal; done: () => void } {
  const ctl = new AbortController();
  const onParent = (): void => ctl.abort();
  if (parent?.aborted) ctl.abort();
  parent?.addEventListener('abort', onParent, { once: true });
  const t = setTimeout(() => ctl.abort(), ms);
  return {
    signal: ctl.signal,
    done: () => {
      clearTimeout(t);
      parent?.removeEventListener('abort', onParent);
    },
  };
}

const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(aborted());
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => (clearTimeout(t), reject(aborted())), { once: true });
  });

/** Runs `fn` over `items` with at most `n` in flight. Stops starting new work after an abort. */
async function pool<T>(items: readonly T[], n: number, fn: (x: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const x = items[next++];
      if (x === undefined) return;
      await fn(x);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
}

interface Ctx {
  deps: WikiDetailsDeps;
  opts: WikiDetailsOptions;
  counts: WikiDetailsResult['requests'];
  tally: { ok: number; failed: number };
  errors: string[];
}

const checkAbort = (c: Ctx): void => {
  if (c.opts.signal?.aborted) throw aborted();
};

async function getJson<T>(c: Ctx, url: string, service: keyof WikiDetailsResult['requests'], init: { accept?: string; nominatim?: boolean; retry429?: boolean } = {}): Promise<T> {
  checkAbort(c);
  for (let attempt = 0; ; attempt++) {
    const lim = limited(c.opts.signal, REQUEST_TIMEOUT_MS);
    try {
      c.counts[service]++;
      const headers: Record<string, string> = { Accept: init.accept ?? 'application/json', ...(init.nominatim ? {} : c.deps.headers) };
      if (init.nominatim && c.deps.userAgent) headers['User-Agent'] = c.deps.userAgent;
      let res: Response;
      try {
        res = await c.deps.fetch(url, { headers, signal: lim.signal });
      } catch {
        if (c.opts.signal?.aborted) throw aborted();
        throw new ProviderError(502, 'upstream_error', 'A Wikimedia/OpenStreetMap service is unreachable');
      }
      if ((res.status === 429 || res.status === 503) && init.retry429 && attempt === 0) {
        const wait = Math.min(5, Number(res.headers.get('retry-after')) || 2);
        lim.done();
        await sleep(wait * 1000, c.opts.signal);
        continue;
      }
      if (!res.ok) throw new ProviderError(res.status === 429 ? 429 : 502, res.status === 429 ? 'rate_limited' : 'upstream_error', `Service returned HTTP ${res.status}`);
      try {
        const j = (await res.json()) as T;
        c.tally.ok++;
        return j;
      } catch {
        throw new ProviderError(502, 'upstream_error', 'Service returned an invalid response');
      }
    } catch (e) {
      if (!(e instanceof ProviderError && e.code === 'aborted')) {
        c.tally.failed++;
        if (c.errors.length < 20) c.errors.push(`${service}: ${e instanceof Error ? e.message : 'failed'}`);
      }
      throw e;
    } finally {
      lim.done();
    }
  }
}

// ───────────── Wikidata SPARQL ─────────────

export interface WdItem {
  qid: string;
  coords: LatLng | null;
  links: number;
  classes: string[];
  images: string[];
  commons?: string;
  website?: string;
  labels: string[];
}

type Binding = Record<string, { value: string } | undefined>;
interface SparqlJson {
  results?: { bindings?: Binding[] };
}

const parsePoint = (wkt: string | undefined): LatLng | null => {
  const m = wkt ? /Point\(\s*(-?[\d.eE+-]+)\s+(-?[\d.eE+-]+)\s*\)/.exec(wkt) : null;
  if (!m) return null;
  const lng = Number(m[1]);
  const lat = Number(m[2]);
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
};

/** SPARQL rows (one per item x class x image x label) -> items. Pure. */
export function parseItems(json: SparqlJson): WdItem[] {
  const by = new Map<string, WdItem>();
  for (const b of json.results?.bindings ?? []) {
    const uri = b.item?.value;
    const qid = uri ? uri.slice(uri.lastIndexOf('/') + 1) : '';
    if (!/^Q\d+$/.test(qid)) continue;
    let it = by.get(qid);
    if (!it) {
      it = { qid, coords: parsePoint(b.loc?.value), links: Number(b.links?.value ?? 0) || 0, classes: [], images: [], labels: [] };
      by.set(qid, it);
    }
    const cls = b.cls?.value;
    if (cls) {
      const q = cls.slice(cls.lastIndexOf('/') + 1);
      if (!it.classes.includes(q)) it.classes.push(q);
    }
    if (b.img?.value && !it.images.includes(b.img.value) && it.images.length < 3) it.images.push(b.img.value);
    if (b.cat?.value && !it.commons) it.commons = `Category:${b.cat.value}`;
    if (b.site?.value && !it.website && /^https?:\/\//i.test(b.site.value)) it.website = b.site.value;
    if (b.lab?.value && !it.labels.includes(b.lab.value)) it.labels.push(b.lab.value);
  }
  return [...by.values()];
}

const langList = (langs: readonly string[]): string => [...new Set([...langs, 'mul'])].map((l) => `"${l}"`).join(',');

/** One `around` query for a cluster (single service: a union of several timed out). */
export function buildAroundSparql(centre: LatLng, radiusKm: number, langs: readonly string[]): string {
  return `SELECT ?item ?loc ?links ?cls ?img ?cat ?site ?lab WHERE {
  SERVICE wikibase:around { ?item wdt:P625 ?loc . bd:serviceParam wikibase:center "Point(${coordKey(centre.lng, 5)} ${coordKey(centre.lat, 5)})"^^geo:wktLiteral ; wikibase:radius "${radiusKm.toFixed(2)}" }
  ?item wdt:P31 ?cls ; wikibase:sitelinks ?links . FILTER(?links >= 1)
  OPTIONAL { ?item wdt:P18 ?img }
  OPTIONAL { ?item wdt:P373 ?cat }
  OPTIONAL { ?item wdt:P856 ?site }
  OPTIONAL { ?item rdfs:label ?lab FILTER(LANG(?lab) IN (${langList(langs)})) }
} LIMIT 6000`;
}

/** Facts for known ids (Wikidata ids found through Wikipedia or an OSM `wikidata` tag). */
export function buildValuesSparql(qids: readonly string[], langs: readonly string[]): string {
  return `SELECT ?item ?loc ?links ?cls ?img ?cat ?site ?lab WHERE {
  VALUES ?item { ${qids.map((q) => `wd:${q}`).join(' ')} }
  ?item wikibase:sitelinks ?links .
  OPTIONAL { ?item wdt:P625 ?loc }
  OPTIONAL { ?item wdt:P31 ?cls }
  OPTIONAL { ?item wdt:P18 ?img }
  OPTIONAL { ?item wdt:P373 ?cat }
  OPTIONAL { ?item wdt:P856 ?site }
  OPTIONAL { ?item rdfs:label ?lab FILTER(LANG(?lab) IN (${langList(langs)})) }
} LIMIT 2000`;
}

const runSparql = (c: Ctx, query: string): Promise<WdItem[]> =>
  getJson<SparqlJson>(c, `${SPARQL_ENDPOINT}?format=json&query=${encodeURIComponent(query)}`, 'sparql', { accept: 'application/sparql-results+json', retry429: true }).then((j) => {
    if (!j.results || !Array.isArray(j.results.bindings)) throw new ProviderError(502, 'upstream_error', 'Wikidata returned an invalid response');
    return parseItems(j);
  });

/** Greedy clusters of points within `km` of a seed (<= `max` each), so one `around` query serves the whole cluster. */
export function clusterPoints<T extends { lat: number; lng: number }>(pts: readonly T[], km = CLUSTER_KM, max = CLUSTER_MAX): T[][] {
  const rest = [...pts];
  const out: T[][] = [];
  while (rest.length > 0) {
    const seed = rest.shift() as T;
    const group = [seed];
    for (let i = 0; i < rest.length && group.length < max; ) {
      const p = rest[i] as T;
      if (haversineM(seed, p) <= km * 1000) {
        group.push(p);
        rest.splice(i, 1);
      } else i++;
    }
    out.push(group);
  }
  return out;
}

// ───────────── Wikidata entities (aliases, sitelinks) ─────────────

interface Entity {
  names: string[];
  sitelinks: Record<string, string>;
}
interface EntitiesJson {
  entities?: Record<
    string,
    {
      labels?: Record<string, { value: string }>;
      aliases?: Record<string, { value: string }[]>;
      sitelinks?: Record<string, { title: string }>;
    }
  >;
}

export const entitiesUrl = (qids: readonly string[], langs: readonly string[]): string =>
  `${WIKIDATA_API}?action=wbgetentities&format=json&origin=*&props=labels|aliases|sitelinks&ids=${qids.join('|')}` +
  `&languages=${langs.join('|')}&sitefilter=${langs.map((l) => `${l}wiki`).join('|')}`;

export function parseEntities(json: EntitiesJson): Map<string, Entity> {
  const out = new Map<string, Entity>();
  for (const [qid, e] of Object.entries(json.entities ?? {})) {
    const names = new Set<string>();
    for (const l of Object.values(e.labels ?? {})) if (l.value) names.add(l.value);
    for (const list of Object.values(e.aliases ?? {})) for (const a of list) if (a.value) names.add(a.value);
    const sitelinks: Record<string, string> = {};
    for (const [site, s] of Object.entries(e.sitelinks ?? {})) if (s.title && /wiki$/.test(site)) sitelinks[site.replace(/wiki$/, '')] = s.title;
    out.set(qid, { names: [...names], sitelinks });
  }
  return out;
}

// ───────────── Wikipedia GeoSearch ─────────────

interface WpPage {
  title?: string;
  coordinates?: { lat?: number; lon?: number }[];
  thumbnail?: { source?: string };
  description?: string;
  pageprops?: { wikibase_item?: string };
  redirects?: { title?: string }[];
}
interface WpJson {
  query?: { pages?: WpPage[] | Record<string, WpPage> };
  error?: unknown;
}

export const wpGeoUrl = (lang: string, lat: number, lng: number, radiusM = WIKI_MATCH_RADIUS_M): string =>
  `https://${lang}.wikipedia.org/w/api.php?action=query&format=json&formatversion=2&origin=*&generator=geosearch` +
  `&ggscoord=${coordKey(lat, 5)}|${coordKey(lng, 5)}&ggsradius=${Math.round(radiusM)}&ggslimit=20` +
  '&prop=coordinates|pageimages|description|pageprops|redirects&piprop=thumbnail&pithumbsize=600&ppprop=wikibase_item' +
  '&rdlimit=200&rdnamespace=0&colimit=20';

interface WpCand {
  lang: string;
  title: string;
  names: string[];
  coords: LatLng;
  qid?: string;
  thumb?: string;
  desc?: string;
}

export function parseWpPages(json: WpJson, lang: string): WpCand[] {
  const raw = json.query?.pages;
  const pages: WpPage[] = Array.isArray(raw) ? raw : Object.values(raw ?? {});
  const out: WpCand[] = [];
  for (const p of pages) {
    const c = p.coordinates?.[0];
    if (!p.title || typeof c?.lat !== 'number' || typeof c.lon !== 'number') continue;
    const clean = p.title.replace(/\s*\([^)]*\)\s*$/, '').trim() || p.title;
    const cand: WpCand = {
      lang,
      title: p.title,
      names: [...new Set([clean, p.title, ...(p.redirects ?? []).flatMap((r) => (r.title ? [r.title] : []))])],
      coords: { lat: c.lat, lng: c.lon },
    };
    const q = p.pageprops?.wikibase_item;
    if (q && /^Q\d+$/.test(q)) cand.qid = q;
    if (p.thumbnail?.source) cand.thumb = p.thumbnail.source;
    if (p.description) cand.desc = p.description;
    out.push(cand);
  }
  return out;
}

// ───────────── Commons gallery ─────────────

const IMAGE_EXT = /\.(jpe?g|png|webp)$/i;

export async function commonsGallery(c: Ctx, category: string, limit: number): Promise<string[]> {
  const title = /^category:/i.test(category) ? category : `Category:${category}`;
  const url = `${COMMONS_API}?action=query&list=categorymembers&cmtitle=${encodeURIComponent(title)}&cmtype=file&cmlimit=${Math.max(10, limit * 3)}&format=json&origin=*`;
  const j = await getJson<{ query?: { categorymembers?: { title?: string }[] } }>(c, url, 'commons');
  return (j.query?.categorymembers ?? []).flatMap((m) => (m.title && IMAGE_EXT.test(m.title) && !/\b(map|plan|logo|flag|coat of arms|diagram)\b/i.test(m.title) ? [m.title] : [])).slice(0, limit);
}

// ───────────── evidence -> PlaceDetails ─────────────

interface Evidence {
  source: 'wikidata' | 'wikipedia' | 'osm';
  coords: LatLng;
  confidence: number;
  qid?: string | undefined;
  links?: number | undefined;
  classes?: string[] | undefined;
  /** Wikidata P18 values. */
  images?: string[] | undefined;
  /** Wikipedia page-image thumbnail URL. */
  thumb?: string | undefined;
  /** Extra Commons images (gallery). */
  gallery?: string[] | undefined;
  commons?: string | undefined;
  website?: string | undefined;
  phone?: string | undefined;
  desc?: string | undefined;
  wikipedia?: { lang: string; title: string } | undefined;
  tags?: Tags | undefined;
  osmId?: string | undefined;
  hours?: PlaceDetails['hours'];
  address?: string | undefined;
  countryCode?: string | undefined;
}

const refCoords = (ref: WikiRef): LatLng => ({ lat: ref.lat, lng: ref.lng });

function unmatchedPlace(ref: WikiRef, confidence = 0): PlaceDetails {
  const coords = refCoords(ref);
  return {
    placeId: `osm:unmatched:${fnv1a(`${ref.name}|${coordKey(ref.lat, 5)},${coordKey(ref.lng, 5)}`).toString(16)}`,
    name: ref.name,
    address: '',
    coords,
    category: 'other',
    providerTypes: [],
    rating: null,
    ratingCount: null,
    priceLevel: null,
    hours: null,
    visitMinutes: DEFAULT_VISIT_MIN.other,
    photos: [],
    indoor: false,
    mapsUrl: mapsUrlFor({ coords, name: ref.name }),
    resolved: true,
    matchConfidence: Math.round(confidence * 100) / 100,
  };
}

export function placeFromEvidence(ref: WikiRef, ev: Evidence, width = 800): PlaceDetails {
  const pickFromClasses = ev.classes && ev.classes.length > 0 ? pickClass(ev.classes.map((q) => [q] as const), ev.links ?? 0) : null;
  const osmCategory = ev.tags ? tagsToCategory(ev.tags) : 'other';
  const pick = osmCategory === 'other' ? (pickFromClasses ?? pickFromDescription(ev.desc)) : null;

  let category = osmCategory;
  let providerTypes: string[] = ev.tags ? decisiveTags(ev.tags) : [];
  let visitMinutes: number = DEFAULT_VISIT_MIN.other;
  let indoor = false;
  if (osmCategory !== 'other' && ev.tags) {
    visitMinutes = typicalVisitMinutes(ev.tags, osmCategory);
    indoor = isIndoor(ev.tags);
  } else if (pick) {
    category = pick.category;
    providerTypes = pick.providerTypes;
    visitMinutes = pick.visitMinutes;
    indoor = pick.indoor;
  }

  const photos: WikiPhoto[] = [];
  const seen = new Set<string>();
  const add = (p: WikiPhoto | null | undefined): void => {
    if (!p || photos.length >= MAX_PHOTOS) return;
    const k = (commonsFileFromUrl(p.url) ?? p.url).toLowerCase().replace(/_/g, ' ');
    if (seen.has(k)) return;
    seen.add(k);
    photos.push(p);
  };
  for (const v of ev.images ?? []) add(photoFromP18(v, width));
  if (ev.thumb) add(photoFromThumbnail(ev.thumb, ev.wikipedia?.lang ?? 'en', width));
  const osmFile = ev.tags ? commonsFromTags(ev.tags) : undefined;
  if (osmFile && /^file:/i.test(osmFile)) add({ url: commonsFileUrl(osmFile, width), credit: commonsPageUrl(osmFile) });
  for (const f of ev.gallery ?? []) add({ url: commonsFileUrl(f, width), credit: commonsPageUrl(f) });

  const popularity =
    ev.source === 'osm' && ev.tags && !ev.qid
      ? popularityFromTags(ev.tags)
      : ev.links !== undefined
        ? popularityFromSitelinks(ev.links, photos.length > 0)
        : 25 + (photos.length > 0 ? 5 : 0);

  const place: PlaceDetails = {
    placeId: ev.qid ? `wd:${ev.qid}` : (ev.osmId ?? `osm:unmatched:${fnv1a(`${ref.name}|${coordKey(ev.coords.lat, 5)}`).toString(16)}`),
    name: ref.name,
    address: ev.address ?? '',
    coords: ev.coords,
    category,
    providerTypes,
    rating: null,
    ratingCount: null,
    priceLevel: null,
    hours: ev.hours ?? null,
    visitMinutes,
    photos: photos.map((p) => p.url),
    photoCredits: photos.map((p) => p.credit),
    indoor,
    mapsUrl: mapsUrlFor({ coords: ev.coords, name: ref.name }),
    resolved: true,
    source: ev.source,
    popularity: Math.max(0, Math.min(100, popularity)),
    matchConfidence: Math.round(Math.min(1, ev.confidence) * 100) / 100,
  };
  if (photos.length === 0) delete place.photoCredits;
  if (ev.qid) place.wikidata = ev.qid;
  if (ev.website) place.website = ev.website;
  if (ev.phone) place.phone = ev.phone;
  if (ev.wikipedia) place.wikipedia = `${ev.wikipedia.lang}:${ev.wikipedia.title}`;
  const commons = ev.commons ?? osmFile;
  if (commons) place.commons = commons;
  if (ev.countryCode) place.countryCode = ev.countryCode;
  return place;
}

// ───────────── Nominatim reverse ─────────────

export const reverseUrl = (lat: number, lng: number): string =>
  `${NOMINATIM_REVERSE}?format=jsonv2&zoom=18&layer=poi&addressdetails=1&extratags=1&namedetails=1&accept-language=en&lat=${coordKey(lat, 6)}&lon=${coordKey(lng, 6)}`;

const addressOf = (a: Record<string, string> | undefined): string => {
  if (!a) return '';
  const street = [a.road ?? a.pedestrian ?? a.footway, a.house_number].filter(Boolean).join(' ');
  return [street, a.suburb ?? a.neighbourhood, a.city ?? a.town ?? a.village].filter(Boolean).join(', ');
};

/** Nominatim name search around the point (bounded ~300 m box): recall for places the reverse lookup walks past. */
export function nameSearchUrl(ref: WikiRef): string {
  const dLat = 0.3 / 111.32;
  const dLng = 0.3 / (111.32 * Math.max(0.05, Math.cos((ref.lat * Math.PI) / 180)));
  const box = [ref.lng - dLng, ref.lat + dLat, ref.lng + dLng, ref.lat - dLat].map((n) => n.toFixed(5)).join(',');
  const q = (ref.name.split(',')[0] ?? ref.name).trim();
  return `${NOMINATIM_SEARCH}?format=jsonv2&bounded=1&limit=5&addressdetails=1&extratags=1&namedetails=1&accept-language=en&q=${encodeURIComponent(q)}&viewbox=${box}`;
}

const hitNames = (h: NominatimHit): string[] => [h.name, ...Object.values(h.namedetails ?? {})].filter((s): s is string => !!s);

/** The best of `hits` whose name matches the saved name (and which lies within `maxM`), as evidence; null otherwise. Pure. */
export function acceptHits(ref: WikiRef, hits: readonly (NominatimHit | null | undefined)[], maxM = 250): Evidence | null {
  const cands = hits.flatMap((hit) => {
    const lat = Number(hit?.lat);
    const lng = Number(hit?.lon);
    const names = hit ? hitNames(hit) : [];
    return hit && Number.isFinite(lat) && Number.isFinite(lng) && names.length > 0 ? [{ hit, names, coords: { lat, lng } }] : [];
  });
  const m = pickWikiMatch(ref.name, refCoords(ref), cands, (x) => x, maxM);
  if (!m) return null;
  const { hit, coords } = m.item;
  const cls = hit.category ?? hit.class;
  const x = hit.extratags ?? {};
  const tags: Tags = { ...x };
  if (cls && hit.type) tags[cls] = hit.type;
  const ev: Evidence = {
    source: 'osm',
    coords,
    confidence: m.score,
    tags,
    hours: parseOpeningHours(x.opening_hours),
    address: addressOf(hit.address),
  };
  if (hit.osm_type && hit.osm_id) ev.osmId = `osm:${hit.osm_type}/${hit.osm_id}`;
  const website = x.website ?? x['contact:website'];
  if (website && /^https?:\/\//i.test(website)) ev.website = website;
  const phone = x.phone ?? x['contact:phone'];
  if (phone) ev.phone = phone;
  if (x.wikidata && /^Q\d+$/.test(x.wikidata)) ev.qid = x.wikidata;
  const wp = x.wikipedia ? /^([a-z-]{2,12}):(.+)$/i.exec(x.wikipedia) : null;
  if (wp?.[1] && wp[2]) ev.wikipedia = { lang: wp[1], title: wp[2] };
  const commons = commonsFromTags(x);
  if (commons) ev.commons = commons;
  const cc = hit.address?.country_code;
  if (cc && /^[A-Za-z]{2}$/.test(cc)) ev.countryCode = cc.toUpperCase();
  return ev;
}

/** The reverse-geocoded object, when (and only when) its name matches the saved name. Pure. */
export const acceptReverse = (ref: WikiRef, hit: NominatimHit | null | undefined): Evidence | null => acceptHits(ref, [hit], 250);

// ───────────── the batch ─────────────

interface Slot {
  i: number;
  ref: WikiRef | null;
  langs: string[];
  tried: DetailsPath[];
  ev: Evidence | null;
  /** Wikidata items near the ref with a visitable class (for the alias round). */
  near: WdItem[];
  /** The cluster's SPARQL answered, and how many Wikidata items (any class) lie within 400 m. */
  sparqlOk: boolean;
  nearAny: number;
  done: boolean;
}

const cacheKey = (ref: WikiRef, gallery: boolean, width: number): string =>
  `wiki:details:v1:${fnv1a(foldText(ref.name)).toString(16)}:${coordKey(ref.lat, 4)},${coordKey(ref.lng, 4)}:${gallery ? 'g' : 'm'}${width}`;

interface Cached {
  place: PlaceDetails;
  source: DetailsReport['source'];
  confidence: number;
}

export function toWikiRef(ref: PlaceRef): WikiRef | null {
  const name = ref.name?.trim();
  if (!name || typeof ref.lat !== 'number' || typeof ref.lng !== 'number' || !Number.isFinite(ref.lat) || !Number.isFinite(ref.lng)) return null;
  return { name, lat: ref.lat, lng: ref.lng, ...(ref.countryCode ? { countryCode: ref.countryCode } : {}) };
}

/**
 * Resolve saved places through Wikidata / Wikipedia / Nominatim (see the file comment). Never needs Overpass.
 * Resolves with one entry per ref (the placeholder `matchConfidence: 0` object when nothing matched, null for refs
 * without a name or coordinates); rejects with `aborted` when cancelled and with a 502 only when every network request failed.
 */
export async function wikiDetailsBatch(deps: WikiDetailsDeps, refs: readonly PlaceRef[], opts: WikiDetailsOptions = {}): Promise<WikiDetailsResult> {
  const width = opts.width ?? 800;
  const gallery = opts.photos === true;
  const ctx: Ctx = {
    deps,
    opts,
    counts: { sparql: 0, wikidataApi: 0, wikipedia: 0, nominatim: 0, commons: 0 },
    tally: { ok: 0, failed: 0 },
    errors: [],
  };
  const slots: Slot[] = refs.map((r, i) => {
    const ref = toWikiRef(r);
    return { i, ref, langs: ref ? languagesFor(ref) : ['en'], tried: [], ev: null, near: [], sparqlOk: false, nearAny: 0, done: !ref };
  });
  const places: (PlaceDetails | null)[] = refs.map(() => null);
  const reports: DetailsReport[] = refs.map(() => ({ source: 'none', tried: [], confidence: 0 }));
  let finished = 0;

  const reportOf = (s: Slot): DetailsReport => ({ source: s.ev?.source ?? 'none', tried: [...s.tried], confidence: s.ev ? Math.round(s.ev.confidence * 100) / 100 : 0 });
  const emit = (s: Slot, final: boolean): void => {
    if (!s.ref) return;
    const place = s.ev ? placeFromEvidence(s.ref, s.ev, width) : unmatchedPlace(s.ref);
    places[s.i] = place;
    reports[s.i] = reportOf(s);
    opts.onPlace?.({ index: s.i, place, report: reports[s.i] as DetailsReport, final });
    if (final) {
      finished++;
      opts.onProgress?.(finished, refs.length);
    }
  };
  // refs without name/coordinates are final from the start
  for (const s of slots)
    if (!s.ref) {
      opts.onPlace?.({ index: s.i, place: null, report: reports[s.i] as DetailsReport, final: true });
      finished++;
      opts.onProgress?.(finished, refs.length);
    }

  // ── 0. cache
  await Promise.all(
    slots.map(async (s) => {
      if (!s.ref) return;
      const hit = await deps.cache.get(cacheKey(s.ref, gallery, width));
      if (!hit) return;
      try {
        const c = JSON.parse(hit) as Cached;
        s.done = true;
        s.tried.push('cache');
        places[s.i] = c.place;
        reports[s.i] = { source: c.source, tried: ['cache'], confidence: c.confidence };
        opts.onPlace?.({ index: s.i, place: c.place, report: reports[s.i] as DetailsReport, final: true });
        finished++;
        opts.onProgress?.(finished, refs.length);
      } catch {
        /* corrupt entry: resolve again */
      }
    }),
  );

  const open = (): Slot[] => slots.filter((s) => s.ref && !s.done);
  const unmatched = (): Slot[] => open().filter((s) => !s.ev);
  checkAbort(ctx);

  const wdEvidence = (it: WdItem, ref: WikiRef, confidence: number): Evidence => {
    const ev: Evidence = { source: 'wikidata', coords: it.coords ?? refCoords(ref), confidence, qid: it.qid, links: it.links, classes: it.classes, images: it.images };
    if (it.commons) ev.commons = it.commons;
    if (it.website) ev.website = it.website;
    return ev;
  };
  const visitable = (it: WdItem): boolean => pickClass(it.classes.map((q) => [q] as const), it.links) !== null;

  // ── 1. SPARQL per cluster
  const todo1 = open();
  if (todo1.length > 0) {
    const clusters = clusterPoints(todo1.map((s) => ({ s, lat: (s.ref as WikiRef).lat, lng: (s.ref as WikiRef).lng })));
    await pool(clusters, 2, async (cl) => {
      const members = cl.map((m) => m.s);
      const centre = { lat: cl.reduce((a, m) => a + m.lat, 0) / cl.length, lng: cl.reduce((a, m) => a + m.lng, 0) / cl.length };
      const radiusKm = Math.max(...cl.map((m) => haversineM(centre, m))) / 1000 + WIKI_MATCH_RADIUS_M / 1000 + 0.05;
      for (const s of members) s.tried.push('wikidata-sparql');
      let items: WdItem[];
      try {
        items = await runSparql(ctx, buildAroundSparql(centre, radiusKm, [...new Set(members.flatMap((s) => s.langs))]));
      } catch (e) {
        if (opts.signal?.aborted) throw e;
        return;
      }
      for (const s of members) {
        const ref = s.ref as WikiRef;
        const near = items.filter((it) => it.coords && haversineM(refCoords(ref), it.coords) <= WIKI_MATCH_RADIUS_M && visitable(it));
        s.near = near;
        s.sparqlOk = true;
        s.nearAny = items.filter((it) => it.coords && haversineM(refCoords(ref), it.coords) <= WIKI_MATCH_RADIUS_M).length;
        const m = pickWikiMatch(ref.name, refCoords(ref), near, (it) => ({ names: it.labels, coords: it.coords as LatLng, links: it.links }));
        if (m) {
          s.ev = wdEvidence(m.item, ref, m.score);
          emit(s, false);
        }
      }
    });
  }
  checkAbort(ctx);

  // ── 2. aliases of nearby candidates + sitelink titles of the matched
  {
    const ids: string[] = [];
    const push = (q: string): void => {
      if (!ids.includes(q) && ids.length < 100) ids.push(q);
    };
    for (const s of slots) if (s.ev?.source === 'wikidata' && !s.done && s.ev.qid) push(s.ev.qid);
    for (const s of unmatched()) {
      const ref = s.ref as WikiRef;
      [...s.near].sort((a, b) => haversineM(refCoords(ref), a.coords as LatLng) - haversineM(refCoords(ref), b.coords as LatLng)).slice(0, 12).forEach((it) => push(it.qid));
    }
    if (ids.length > 0) {
      const langs = [...new Set(open().flatMap((s) => s.langs))];
      const entities = new Map<string, Entity>();
      for (let i = 0; i < ids.length; i += 50) {
        try {
          const j = await getJson<EntitiesJson>(ctx, entitiesUrl(ids.slice(i, i + 50), langs), 'wikidataApi');
          for (const [q, e] of parseEntities(j)) entities.set(q, e);
        } catch (e) {
          if (opts.signal?.aborted) throw e;
        }
      }
      const titleFor = (s: Slot, qid: string): { lang: string; title: string } | undefined => {
        const e = entities.get(qid);
        if (!e) return undefined;
        for (const l of s.langs) {
          const t = e.sitelinks[l];
          if (t) return { lang: l, title: t };
        }
        const first = Object.entries(e.sitelinks)[0];
        return first ? { lang: first[0], title: first[1] } : undefined;
      };
      for (const s of open()) {
        const ref = s.ref as WikiRef;
        if (s.ev?.qid) {
          s.tried.push('wikidata-entities');
          const t = titleFor(s, s.ev.qid);
          if (t) s.ev.wikipedia = t;
          emit(s, false);
        } else if (s.near.length > 0) {
          s.tried.push('wikidata-entities');
          const m = pickWikiMatch(ref.name, refCoords(ref), s.near, (it) => ({ names: [...it.labels, ...(entities.get(it.qid)?.names ?? [])], coords: it.coords as LatLng, links: it.links }));
          if (m) {
            s.ev = wdEvidence(m.item, ref, m.score);
            const t = titleFor(s, m.item.qid);
            if (t) s.ev.wikipedia = t;
            emit(s, false);
          }
        }
      }
    }
  }
  checkAbort(ctx);

  // ── 3. Wikipedia GeoSearch per unmatched place
  // Skipped where Wikidata answered and knows nothing within 400 m (everyday places), and after a 429.
  const wpMatched: Slot[] = [];
  let wpBlocked = false;
  await pool(unmatched().filter((s) => !(s.sparqlOk && s.nearAny === 0)), 2, async (s) => {
    const ref = s.ref as WikiRef;
    if (wpBlocked) return;
    const langs = s.langs.slice(0, 3);
    s.tried.push('wikipedia-geosearch');
    for (const lang of langs) {
      checkAbort(ctx);
      let cands: WpCand[];
      try {
        const key = `wiki:wpgeo:v1:${lang}:${coordKey(ref.lat, 5)},${coordKey(ref.lng, 5)}`;
        cands = await cached(deps.cache, key, 6 * HOUR, async () => {
          const j = await getJson<WpJson>(ctx, wpGeoUrl(lang, ref.lat, ref.lng), 'wikipedia');
          if (j.error) throw new ProviderError(502, 'upstream_error', 'Wikipedia returned an error');
          return parseWpPages(j, lang);
        });
      } catch (e) {
        if (opts.signal?.aborted) throw e;
        if (e instanceof ProviderError && e.status === 429) {
          wpBlocked = true;
          return;
        }
        continue;
      }
      const m = pickWikiMatch(ref.name, refCoords(ref), cands, (c) => ({ names: c.names, coords: c.coords }));
      if (m) {
        const c = m.item;
        const ev: Evidence = { source: 'wikipedia', coords: c.coords, confidence: m.score, wikipedia: { lang: c.lang, title: c.title } };
        if (c.qid) ev.qid = c.qid;
        if (c.desc) ev.desc = c.desc;
        if (c.thumb) ev.thumb = c.thumb;
        s.ev = ev;
        wpMatched.push(s);
        emit(s, false);
        return;
      }
    }
  });
  checkAbort(ctx);

  /** Wikidata ids found through Wikipedia / OSM: ONE query for class, image, website, sitelinks. */
  const enrich = async (list: Slot[]): Promise<void> => {
    const withQid = list.filter((s) => s.ev?.qid && s.ev.links === undefined);
    if (withQid.length === 0) return;
    const qids = [...new Set(withQid.map((s) => s.ev?.qid as string))].slice(0, 100);
    let items: WdItem[];
    for (const s of withQid) s.tried.push('wikidata-id');
    try {
      items = await runSparql(ctx, buildValuesSparql(qids, [...new Set(withQid.flatMap((s) => s.langs))]));
    } catch (e) {
      if (opts.signal?.aborted) throw e;
      return;
    }
    const by = new Map(items.map((it) => [it.qid, it]));
    for (const s of withQid) {
      const ev = s.ev as Evidence;
      const it = by.get(ev.qid as string);
      if (!it) continue;
      ev.links = it.links;
      ev.classes = it.classes;
      ev.images = it.images;
      if (it.commons) ev.commons = ev.commons ?? it.commons;
      if (it.website) ev.website = ev.website ?? it.website;
      // a Wikipedia thumbnail credit is filled in by photoFromThumbnail; P18 comes first in the photo order
      emit(s, false);
    }
  };
  await enrich(wpMatched);

  // ── 4. Nominatim reverse for the rest
  const maxNom = Math.max(0, Math.round(opts.maxNominatim ?? DEFAULT_MAX_NOMINATIM));
  const osmMatched: Slot[] = [];
  let used = 0;
  for (const s of unmatched()) {
    if (used >= maxNom) break;
    checkAbort(ctx);
    const ref = s.ref as WikiRef;
    s.tried.push('nominatim-reverse');
    used++;
    try {
      const key = `wiki:rev:v1:${coordKey(ref.lat, 5)},${coordKey(ref.lng, 5)}`;
      const hit = await cached(deps.cache, key, 6 * HOUR, () =>
        throttled(async () => {
          checkAbort(ctx);
          return getJson<NominatimHit>(ctx, reverseUrl(ref.lat, ref.lng), 'nominatim', { nominatim: true });
        }),
      );
      const ev = acceptReverse(ref, hit);
      if (ev) {
        s.ev = ev;
        osmMatched.push(s);
        emit(s, false);
      }
    } catch (e) {
      if (opts.signal?.aborted) throw e;
      if (e instanceof ProviderError && e.status === 429) break; // stop politely
    }
  }
  // the reverse lookup returns the NEAREST object: in a dense street that is the neighbour. A name search inside a
  // 300 m box finds the place itself; it spends what is left of the same Nominatim budget.
  for (const s of unmatched()) {
    if (used >= maxNom) break;
    checkAbort(ctx);
    const ref = s.ref as WikiRef;
    if (!s.tried.includes('nominatim-reverse')) continue; // the reverse path was never attempted for it
    s.tried.push('nominatim-search');
    used++;
    try {
      const key = `wiki:nsearch:v1:${fnv1a(foldText(ref.name)).toString(16)}:${coordKey(ref.lat, 4)},${coordKey(ref.lng, 4)}`;
      const hits = await cached(deps.cache, key, 6 * HOUR, () =>
        throttled(async () => {
          checkAbort(ctx);
          return getJson<NominatimHit[]>(ctx, nameSearchUrl(ref), 'nominatim', { nominatim: true });
        }),
      );
      const ev = Array.isArray(hits) ? acceptHits(ref, hits, 300) : null;
      if (ev) {
        s.ev = ev;
        osmMatched.push(s);
        emit(s, false);
      }
    } catch (e) {
      if (opts.signal?.aborted) throw e;
      if (e instanceof ProviderError && e.status === 429) break;
    }
  }
  await enrich(osmMatched);
  checkAbort(ctx);

  // ── 5. gallery, then finish
  if (gallery) {
    const withCat = open().filter((s) => s.ev && (s.ev.commons?.toLowerCase().startsWith('category:') ?? false));
    // sequential with a small gap: Commons rate-limits anonymous bursts (measured: HTTP 429 after ~10 quick requests)
    let first = true;
    for (const s of withCat) {
      const ev = s.ev as Evidence;
      checkAbort(ctx);
      s.tried.push('commons-gallery');
      try {
        const key = `wiki:gal:v1:${fnv1a(ev.commons as string).toString(16)}`;
        if (!first && (await deps.cache.get(key)) === null) await sleep(GALLERY_GAP_MS, opts.signal);
        first = false;
        ev.gallery = await cached(deps.cache, key, 7 * DAY, () => commonsGallery(ctx, ev.commons as string, 5));
        emit(s, false);
      } catch (e) {
        if (opts.signal?.aborted) throw e;
        if (e instanceof ProviderError && e.status === 429) break; // stop politely, the main photo is already there
      }
    }
  }

  for (const s of open()) {
    emit(s, true);
    s.done = true;
    const place = places[s.i] as PlaceDetails;
    const ok = s.ev !== null;
    // a miss is cached only when the network answered (a dead network must not poison the cache)
    if (ok || ctx.tally.failed === 0)
      await deps.cache.put(cacheKey(s.ref as WikiRef, gallery, width), JSON.stringify({ place, source: reports[s.i]?.source ?? 'none', confidence: reports[s.i]?.confidence ?? 0 } satisfies Cached), ok ? TTL_FOUND : TTL_MISSING);
  }

  const attempted = ctx.tally.ok + ctx.tally.failed;
  if (attempted > 0 && ctx.tally.ok === 0 && !places.some((p) => p && (p.matchConfidence ?? 0) > 0))
    throw new ProviderError(502, 'upstream_error', 'Wikidata, Wikipedia and OpenStreetMap are unavailable');
  return { places, reports, requests: ctx.counts, ok: ctx.tally.ok, failed: ctx.tally.failed, errors: ctx.errors };
}
