/**
 * Keyless places provider: OpenStreetMap (Overpass + Nominatim) for facts, Wikimedia (Wikidata, Commons,
 * Wikipedia) for photos. Everything is callable straight from a browser (CORS verified, see overpass.ts).
 * OSM has no ratings, prices or popular times: those stay null and `capabilities` says so.
 */
import { DEFAULT_VISIT_MIN, haversineM, mapsUrlFor, type Category, type LatLng } from '@detour/shared';
import { cached, coordKey, DAY, fnv1a, resolveDeps, ProviderError, type KeyValueCache, type ProviderDeps } from '../core';
import { throttled } from '../geocode';
import { opensAfter21, type NearbyQuery, type PlaceDetails, type PlaceRef, type PlacesCapabilities, type PlacesProvider } from '../places/types';
import {
  elementCoords,
  foldText,
  MATCH_MIN_NAME,
  MATCH_MIN_SCORE,
  nameSimilarity,
  nameVariants,
  pickBest,
  type OsmElement,
} from './match';
import { parseOpeningHours } from './openingHours';
import { OverpassClient, TTL_DETAILS, TTL_NEARBY, type OverpassOptions } from './overpass';
import { commonsFileUrl, commonsFromTags, commonsPageUrl, resizePhotoUrl, resolvePhotos, type PhotoResult } from './photos';
import {
  decisiveTags,
  isIndoor,
  isNoise,
  overpassFilters,
  tagsToCategory,
  typicalVisitMinutes,
  type Tags,
} from './tags';

export interface OsmOptions extends ProviderDeps, Omit<OverpassOptions, keyof ProviderDeps> {
  /** Sent as User-Agent to Nominatim when given (servers only; browsers must leave it unset). */
  nominatimUserAgent?: string;
  /** Width of the URLs placed in `photos` (default 800). */
  photoWidth?: number;
}

export interface BatchOptions {
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
  /** Also resolve Wikimedia photos (default false: use photosFor() lazily). */
  photos?: boolean;
}

export const OSM_CAPABILITIES: PlacesCapabilities = { ratings: false, price: false, popularTimes: false, photos: true };

const ALL_CATEGORIES: Category[] = ['food', 'cafe', 'viewpoint', 'nature', 'water', 'culture', 'shopping', 'activity', 'transport', 'stay'];
const R_NEAR = 120;
const R_WIDE = 400;
const CELL_DEG = 0.009; // ~1 km
const MAX_REFS_PER_QUERY = 25;

/**
 * Popularity 0..100 from public notability tags (NOT a rating):
 *   wikidata 25 + wikipedia 20 + tourism=attraction 15 + heritage/UNESCO 10 + stars (2 per star, max 10)
 *   + name translations (1 per `name:xx`, max 15) + website 5 + opening_hours 5 + image/commons 5, capped at 100.
 */
export function popularityFromTags(t: Tags): number {
  let p = 0;
  if (t.wikidata) p += 25;
  if (t.wikipedia) p += 20;
  if (t.tourism === 'attraction') p += 15;
  if (t.heritage || t['ref:whc'] || t['whc:inscription_date']) p += 10;
  const stars = Number.parseFloat(t.stars ?? '');
  if (Number.isFinite(stars) && stars > 0) p += Math.min(10, Math.round(stars * 2));
  p += Math.min(15, Object.keys(t).filter((k) => /^name:[a-z]{2,3}$/.test(k)).length);
  if (t.website || t['contact:website']) p += 5;
  if (t.opening_hours) p += 5;
  if (t.image || t.wikimedia_commons) p += 5;
  return Math.min(100, p);
}

const addressFromTags = (t: Tags): string => {
  if (t['addr:full']) return t['addr:full'];
  const street = [t['addr:street'], t['addr:housenumber']].filter(Boolean).join(' ');
  return [street, t['addr:city'] ?? t['addr:town'] ?? t['addr:village']].filter(Boolean).join(', ');
};

const osmId = (e: { type: string; id: number }): string => `osm:${e.type}/${e.id}`;

interface NominatimHit {
  osm_type?: string;
  osm_id?: number;
  lat?: string;
  lon?: string;
  category?: string;
  type?: string;
  importance?: number;
  name?: string;
  display_name?: string;
  address?: Record<string, string>;
  extratags?: Record<string, string>;
  namedetails?: Record<string, string>;
}

const cellKey = (p: LatLng): string => {
  const kLat = Math.floor(p.lat / CELL_DEG);
  const kLng = Math.floor((p.lng * Math.cos((p.lat * Math.PI) / 180)) / CELL_DEG);
  return `${kLat}:${kLng}`;
};

interface CoordItem {
  idx: number;
  ref: PlaceRef;
  name: string;
  at: LatLng;
}

export class OsmPlacesProvider implements PlacesProvider {
  readonly mock = false;
  readonly capabilities = OSM_CAPABILITIES;

  private f: typeof fetch;
  private cache: KeyValueCache;
  private overpass: OverpassClient;
  private width: number;

  constructor(private opts: OsmOptions = {}) {
    const r = resolveDeps(opts);
    this.f = r.fetch;
    this.cache = r.cache;
    this.overpass = new OverpassClient({ ...opts, fetch: this.f, cache: this.cache });
    this.width = opts.photoWidth ?? 800;
  }

  /** Overpass requests sent upstream so far (diagnostics). */
  get overpassRequests(): number {
    return this.overpass.requests;
  }

  // ───────────── mapping ─────────────

  private fromElement(e: OsmElement, confidence: number): PlaceDetails {
    const t = e.tags ?? {};
    const coords = elementCoords(e);
    const category = tagsToCategory(t);
    const commons = commonsFromTags(t);
    const file = commons && /^file:/i.test(commons) ? commons : undefined;
    const place: PlaceDetails = {
      placeId: osmId(e),
      name: t.name ?? t['name:en'] ?? '',
      address: addressFromTags(t),
      coords,
      category,
      providerTypes: decisiveTags(t),
      rating: null,
      ratingCount: null,
      priceLevel: null,
      hours: parseOpeningHours(t.opening_hours),
      visitMinutes: typicalVisitMinutes(t, category),
      photos: file ? [commonsFileUrl(file, this.width)] : [],
      indoor: isIndoor(t),
      mapsUrl: mapsUrlFor({ coords, name: t.name ?? '' }),
      resolved: true,
      source: 'osm',
      popularity: popularityFromTags(t),
      matchConfidence: Math.round(Math.min(1, confidence) * 100) / 100,
    };
    if (file) place.photoCredits = [commonsPageUrl(file)];
    const website = t.website ?? t['contact:website'];
    if (website) place.website = website;
    const phone = t.phone ?? t['contact:phone'];
    if (phone) place.phone = phone;
    if (t.wikidata) place.wikidata = t.wikidata;
    if (t.wikipedia) place.wikipedia = t.wikipedia;
    if (commons) place.commons = commons;
    const cc = t['addr:country'];
    if (cc && /^[A-Za-z]{2}$/.test(cc)) place.countryCode = cc.toUpperCase();
    return place;
  }

  /** Built only from what the caller told us: no other place's data is attached. */
  private unmatched(ref: PlaceRef, name: string, confidence: number): PlaceDetails {
    const coords = typeof ref.lat === 'number' && typeof ref.lng === 'number' ? { lat: ref.lat, lng: ref.lng } : null;
    const idSrc = ref.placeId ?? ref.cid ?? ref.ftid ?? `${name}|${coords ? `${coordKey(coords.lat, 5)},${coordKey(coords.lng, 5)}` : ''}`;
    return {
      placeId: ref.placeId ?? `osm:unmatched:${fnv1a(idSrc).toString(16)}`,
      name,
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
      mapsUrl: mapsUrlFor({ ...(ref.cid ? { cid: ref.cid } : {}), coords, name }),
      resolved: coords !== null,
      source: 'osm',
      matchConfidence: Math.round(confidence * 100) / 100,
    };
  }

  // ───────────── details ─────────────

  async details(ref: PlaceRef): Promise<PlaceDetails | null> {
    const [p] = await this.detailsBatch([ref], { photos: true });
    return p ?? null;
  }

  /**
   * Resolve many refs with few requests: coordinate refs are grouped per ~1 km cell (<= 25 per Overpass query,
   * one union of `around` clauses), widened once to 400 m for the ones that did not match. Name-only refs go
   * through Nominatim one by one (shared 1 req/s queue). Result order = input order; null = nothing known
   * (no name) or the upstream failed for that group.
   */
  async detailsBatch(refs: readonly PlaceRef[], opts: BatchOptions = {}): Promise<(PlaceDetails | null)[]> {
    const out: (PlaceDetails | null)[] = refs.map(() => null);
    const total = refs.length;
    let done = 0;
    const tick = (n = 1): void => {
      done += n;
      opts.onProgress?.(Math.min(done, total), total);
    };
    const aborted = (): void => {
      if (opts.signal?.aborted) throw new ProviderError(499, 'aborted', 'Request aborted');
    };

    const coordItems: CoordItem[] = [];
    const nameOnly: { idx: number; ref: PlaceRef; name: string }[] = [];
    const byId: { idx: number; ref: PlaceRef; type: string; id: string }[] = [];
    refs.forEach((ref, idx) => {
      const name = ref.name?.trim() ?? '';
      const m = /^osm:(node|way|relation)\/(\d+)$/.exec(ref.placeId ?? '');
      if (m && m[1] && m[2]) byId.push({ idx, ref, type: m[1], id: m[2] });
      else if (name && typeof ref.lat === 'number' && typeof ref.lng === 'number' && Number.isFinite(ref.lat) && Number.isFinite(ref.lng))
        coordItems.push({ idx, ref, name, at: { lat: ref.lat, lng: ref.lng } });
      else if (name) nameOnly.push({ idx, ref, name });
      else tick();
    });

    let failures = 0;
    let attempts = 0;

    for (const b of byId) {
      aborted();
      attempts++;
      try {
        const els = await this.overpass.query(`${b.type}(${b.id});out tags center;`, TTL_DETAILS, opts.signal);
        const e = els[0];
        out[b.idx] = e?.tags ? this.fromElement(e, 1) : b.ref.name ? this.unmatched(b.ref, b.ref.name, 0) : null;
      } catch (err) {
        if (err instanceof ProviderError && err.code === 'aborted') throw err;
        failures++;
      }
      tick();
    }

    // group coordinate refs per cell, then chunk
    const cells = new Map<string, CoordItem[]>();
    for (const it of coordItems) {
      const k = cellKey(it.at);
      const g = cells.get(k);
      if (g) g.push(it);
      else cells.set(k, [it]);
    }
    const chunks: CoordItem[][] = [];
    for (const g of cells.values()) for (let i = 0; i < g.length; i += MAX_REFS_PER_QUERY) chunks.push(g.slice(i, i + MAX_REFS_PER_QUERY));

    for (const chunk of chunks) {
      aborted();
      attempts++;
      try {
        const results = await this.matchChunk(chunk, opts.signal);
        chunk.forEach((it, i) => (out[it.idx] = results[i] ?? null));
      } catch (err) {
        if (err instanceof ProviderError && err.code === 'aborted') throw err;
        failures++;
      }
      tick(chunk.length);
    }

    for (const n of nameOnly) {
      aborted();
      attempts++;
      try {
        out[n.idx] = await this.geocodeByName(n.ref, n.name);
      } catch (err) {
        if (err instanceof ProviderError && err.code === 'aborted') throw err;
        failures++;
      }
      tick();
    }

    if (attempts > 0 && failures === attempts) throw new ProviderError(502, 'upstream_error', 'OpenStreetMap services are unavailable');

    if (opts.photos) await this.attachPhotos(out, opts.signal);
    return out;
  }

  private async matchChunk(chunk: CoordItem[], signal?: AbortSignal): Promise<PlaceDetails[]> {
    const results: (PlaceDetails | undefined)[] = chunk.map(() => undefined);
    const fallbacks: PlaceDetails[] = chunk.map((it) => this.unmatched(it.ref, it.name, 0));
    let pending = chunk.map((_, i) => i);

    for (const radius of [R_NEAR, R_WIDE]) {
      if (pending.length === 0) break;
      const stmts = pending.map((i) => {
        const at = (chunk[i] as CoordItem).at;
        return `nwr(around:${radius},${coordKey(at.lat, 5)},${coordKey(at.lng, 5)})[name];`;
      });
      const cap = Math.min(3000, 400 * pending.length);
      const els = await this.overpass.query(`(${stmts.join('')});out tags center ${cap};`, TTL_DETAILS, signal);
      const still: number[] = [];
      for (const i of pending) {
        const it = chunk[i] as CoordItem;
        const pick = pickBest(it.name, it.at, els, radius);
        if (pick?.confident) results[i] = this.fromElement(pick.best.element, pick.best.score);
        else {
          still.push(i);
          if (pick) fallbacks[i] = this.unmatched(it.ref, it.name, Math.min(pick.best.score, 0.59));
        }
      }
      pending = still;
    }
    return chunk.map((_, i) => results[i] ?? (fallbacks[i] as PlaceDetails));
  }

  // ───────────── name-only (Nominatim) ─────────────

  private async nominatimSearch(q: string, countryCodes: readonly string[] = [], limit = 3): Promise<NominatimHit[]> {
    const cc = countryCodes.filter((c) => /^[A-Za-z]{2}$/.test(c)).map((c) => c.toLowerCase()).slice(0, 8);
    const url =
      `https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&extratags=1&namedetails=1&limit=${limit}&accept-language=en${cc.length > 0 ? `&countrycodes=${cc.join(',')}` : ''}&q=` +
      encodeURIComponent(q);
    const ck = `${q}|${cc.join(',')}|${limit}`;
    return cached(this.cache, `osm:nom:${fnv1a(ck).toString(16)}:${ck.length}`, 30 * DAY, () =>
      throttled(async () => {
        const headers: Record<string, string> = { Accept: 'application/json' };
        if (this.opts.nominatimUserAgent) headers['User-Agent'] = this.opts.nominatimUserAgent;
        let res: Response;
        try {
          res = await this.f(url, { headers });
        } catch {
          throw new ProviderError(502, 'upstream_error', 'Geocoding service is unreachable');
        }
        if (!res.ok) throw new ProviderError(502, 'upstream_error', `Geocoding service returned HTTP ${res.status}`);
        try {
          const j = (await res.json()) as unknown;
          return Array.isArray(j) ? (j as NominatimHit[]) : [];
        } catch {
          throw new ProviderError(502, 'upstream_error', 'Geocoding service returned an invalid response');
        }
      }),
    );
  }

  /** Confidence of a Nominatim hit for the wanted name (0 = not this place). */
  private scoreHit(hit: NominatimHit, variants: string[], firstTokens: string[], min: number): number {
    if (!hit.lat || !hit.lon) return 0;
    const names = [hit.name, ...Object.values(hit.namedetails ?? {})].filter((s): s is string => !!s);
    let sim = 0;
    for (const v of variants) for (const n of names) sim = Math.max(sim, nameSimilarity(v, n));
    // all words of the wanted name appear in the full display name -> weaker but real evidence
    const disp = new Set(foldText(hit.display_name ?? '').split(' '));
    if (firstTokens.length > 0 && firstTokens.every((w) => disp.has(w))) sim = Math.max(sim, 0.6);
    if (sim < min) return 0;
    return 0.75 * sim + 0.25 * Math.min(1, (hit.importance ?? 0) / 0.5);
  }

  private async geocodeByName(ref: PlaceRef, name: string): Promise<PlaceDetails> {
    const parts = name.split(',').map((s) => s.trim()).filter(Boolean);
    const tries = [name];
    if (parts.length > 2 && parts[0] && parts[parts.length - 1]) tries.push(`${parts[0]}, ${parts[parts.length - 1]}`);
    const variants = nameVariants(name);
    const firstTokens = foldText(variants[variants.length - 1] ?? name).split(' ').filter(Boolean);
    const biased = ref.bias?.countryCodes ?? [];

    // 1. inside the countries the user already has places in (a confident hit ends it), 2. worldwide
    for (const cc of biased.length > 0 ? [biased, []] : [[]]) {
      for (const q of tries) {
        const hits = await this.nominatimSearch(q, cc);
        let best: { hit: NominatimHit; conf: number } | null = null;
        for (const hit of hits) {
          const conf = this.scoreHit(hit, variants, firstTokens, MATCH_MIN_NAME);
          if (conf > 0 && (!best || conf > best.conf)) best = { hit, conf };
        }
        if (best && (cc.length === 0 || best.conf >= MATCH_MIN_SCORE)) return this.fromNominatim(best.hit, best.conf, ref, name);
      }
    }
    return this.unmatched(ref, name, 0);
  }

  /** The best few Nominatim hits for a name (biased countries first, then worldwide), for the "Review" pick. Nothing is applied. */
  async nameCandidates(ref: PlaceRef, limit = 5): Promise<PlaceDetails[]> {
    const name = ref.name?.trim() ?? '';
    if (!name) return [];
    const variants = nameVariants(name);
    const firstTokens = foldText(variants[variants.length - 1] ?? name).split(' ').filter(Boolean);
    const seen = new Set<string>();
    const out: PlaceDetails[] = [];
    const biased = ref.bias?.countryCodes ?? [];
    for (const cc of biased.length > 0 ? [biased, []] : [[]]) {
      for (const hit of await this.nominatimSearch(name, cc, limit)) {
        const conf = this.scoreHit(hit, variants, firstTokens, 0.3);
        const key = `${hit.osm_type}/${hit.osm_id}`;
        if (conf <= 0 || seen.has(key)) continue;
        seen.add(key);
        out.push(this.fromNominatim(hit, conf, ref, name));
      }
    }
    return out.sort((a, b) => (b.matchConfidence ?? 0) - (a.matchConfidence ?? 0)).slice(0, limit);
  }

  private fromNominatim(h: NominatimHit, conf: number, ref: PlaceRef, name: string): PlaceDetails {
    const x = h.extratags ?? {};
    const tags: Tags = { ...x };
    if (h.category && h.type) tags[h.category] = h.type;
    const coords = { lat: Number(h.lat), lng: Number(h.lon) };
    const category = tagsToCategory(tags);
    const commons = commonsFromTags(x);
    const file = commons && /^file:/i.test(commons) ? commons : undefined;
    const place: PlaceDetails = {
      placeId: h.osm_type && h.osm_id ? `osm:${h.osm_type}/${h.osm_id}` : `osm:geo:${fnv1a(name).toString(16)}`,
      name: ref.name?.trim() || h.name || name,
      address: h.display_name ?? '',
      coords,
      category,
      providerTypes: h.category && h.type ? [`${h.category}=${h.type}`] : [],
      rating: null,
      ratingCount: null,
      priceLevel: null,
      hours: parseOpeningHours(x.opening_hours),
      visitMinutes: typicalVisitMinutes(tags, category),
      photos: file ? [commonsFileUrl(file, this.width)] : [],
      indoor: isIndoor(tags),
      mapsUrl: mapsUrlFor({ ...(ref.cid ? { cid: ref.cid } : {}), coords, name }),
      resolved: true,
      source: 'osm',
      popularity: popularityFromTags(tags),
      matchConfidence: Math.round(conf * 100) / 100,
    };
    if (file) place.photoCredits = [commonsPageUrl(file)];
    const cc = h.address?.country_code;
    if (cc) place.countryCode = cc.toUpperCase();
    const website = x.website ?? x['contact:website'];
    if (website) place.website = website;
    const phone = x.phone ?? x['contact:phone'];
    if (phone) place.phone = phone;
    if (x.wikidata) place.wikidata = x.wikidata;
    if (x.wikipedia) place.wikipedia = x.wikipedia;
    if (commons) place.commons = commons;
    return place;
  }

  // ───────────── nearby ─────────────

  async nearby(q: NearbyQuery, opts: { signal?: AbortSignal } = {}): Promise<PlaceDetails[]> {
    const cats = (q.categories && q.categories.length > 0 ? q.categories : ALL_CATEGORIES).filter((c) => c !== 'other');
    if (cats.length === 0) return [];
    const want = new Set<Category>(cats);
    const radius = Math.round(Math.min(Math.max(q.radiusM, 50), 10_000));
    const limit = Math.max(1, Math.min(q.limit ?? 60, 200));
    const centre = { lat: q.lat, lng: q.lng };
    const at = `${radius},${coordKey(q.lat, 4)},${coordKey(q.lng, 4)}`;
    const stmts = overpassFilters(cats).map((f) => `nwr(around:${at})["name"]${f};`);
    const cap = Math.min(2500, Math.max(400, limit * 12));
    const els = await this.overpass.query(`(${stmts.join('')});out tags center ${cap};`, TTL_NEARBY, opts.signal);

    const seen = new Set<string>();
    const places: PlaceDetails[] = [];
    const tagCount = new Map<string, number>();
    for (const e of els) {
      const t = e.tags;
      if (!t?.name || isNoise(t)) continue;
      const id = osmId(e);
      if (seen.has(id)) continue;
      seen.add(id);
      if (!want.has(tagsToCategory(t))) continue;
      const c = elementCoords(e);
      if (!c || haversineM(centre, c) > radius + 50) continue;
      const p = this.fromElement(e, 1);
      if (q.openAfter21 && !opensAfter21(p.hours)) continue;
      tagCount.set(p.placeId, Object.keys(t).length);
      places.push(p);
    }

    // same (folded) name within 50 m = same place (node + building way, duplicated entrances): keep the richest
    const groups = new Map<string, PlaceDetails[]>();
    const kept: PlaceDetails[] = [];
    const richness = (p: PlaceDetails): number => (tagCount.get(p.placeId) ?? 0) + (p.hours ? 5 : 0) + (p.wikidata ? 5 : 0);
    for (const p of places.sort((a, b) => richness(b) - richness(a))) {
      const key = foldText(p.name);
      const g = groups.get(key) ?? [];
      if (g.some((o) => o.coords && p.coords && haversineM(o.coords, p.coords) <= 50)) continue;
      g.push(p);
      groups.set(key, g);
      kept.push(p);
    }
    const dist = (p: PlaceDetails): number => (p.coords ? haversineM(centre, p.coords) : Infinity);
    kept.sort((a, b) => (b.popularity ?? 0) - (a.popularity ?? 0) || dist(a) - dist(b));
    return kept.slice(0, limit);
  }

  // ───────────── photos ─────────────

  /** Lazily resolve Wikimedia Commons photos (+ attribution pages) for a place returned by this provider. */
  photosFor(p: Pick<PlaceDetails, 'wikidata' | 'wikipedia' | 'commons'>, width = this.width): Promise<PhotoResult> {
    return resolvePhotos(this.f, this.cache, { wikidata: p.wikidata, wikipedia: p.wikipedia, commons: p.commons }, width);
  }

  private async attachPhotos(list: (PlaceDetails | null)[], signal?: AbortSignal): Promise<void> {
    const todo = list.filter((p): p is PlaceDetails => !!p && (!!p.wikidata || !!p.wikipedia || !!p.commons));
    let next = 0;
    const worker = async (): Promise<void> => {
      for (;;) {
        const p = todo[next++];
        if (!p || signal?.aborted) return;
        const r = await this.photosFor(p).catch(() => null);
        if (r && r.photos.length > 0) {
          p.photos = r.photos;
          p.photoCredits = r.photoCredits;
        }
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
  }

  /** `photos[]` entries are already loadable https URLs; this only re-sizes them. */
  photoUrl(ref: string, maxWidth: number): string {
    return resizePhotoUrl(ref, maxWidth);
  }

  async photo(ref: string, maxWidth: number): Promise<Response> {
    if (!/^https:\/\/(commons\.wikimedia\.org|upload\.wikimedia\.org|thumb\.wikimedia\.org)\//.test(ref))
      throw new ProviderError(404, 'not_found', 'Unknown photo reference');
    return this.f(this.photoUrl(ref, maxWidth));
  }
}
