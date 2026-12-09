/**
 * Discover candidates from several keyless public sources at once, so one broken service never empties the screen:
 *   Wikipedia GeoSearch (first paint, ~1-2 s) -> Wikidata SPARQL (famous first, ~2-8 s) -> Nominatim keyword
 *   searches (everyday places, paged + tiled, 1 req/s, request budget) -> Overpass as a BONUS (ONE attempt, 8 s cap;
 *   public mirrors have been down for weeks, so a failure is not a degraded state and a dead mirror is not retried
 *   for a few minutes).
 * Every source has its own timeout, so the stream ALWAYS reaches a terminal state: each source ends `ok`, `empty`
 * or `failed` (`partial` when it delivered something and then failed or timed out). Results are merged by Wikidata
 * id, OSM id, then normalised name within 60 m, preferring the richer record. `degraded` is only about the
 * non-bonus sources; `everydayCoverage` says whether enough food/cafe places actually came back.
 *
 * details()/detailsBatch() for SAVED places go keyless first (wiki/wikiDetails.ts: Wikidata -> Wikipedia ->
 * Nominatim reverse), Overpass only as a short optional last attempt when a mirror answered recently.
 */
import { haversineM, type Category, type LatLng, type PhotoMeta } from '@detour/shared';
import { PhotoFallback, type FallbackOptions, type FallbackResult, type PhotoItem } from '../photos';
import { ProviderError, resolveDeps, type KeyValueCache, type ProviderDeps } from '../core';
import { foldText, nameSimilarity } from '../osm/match';
import { OSM_CAPABILITIES, OsmPlacesProvider, type BatchOptions, type OsmOptions } from '../osm/OsmPlacesProvider';
import { wikiDetailsBatch, type DetailsPath, type DetailsReport, type DetailsUpdate, type WikiDetailsResult } from '../wiki/wikiDetails';
import type { PhotoResult } from '../osm/photos';
import { commonsFileFromUrl } from '../wiki/images';
import { nominatimNearby } from '../wiki/nominatimNearby';
import { wikidataNearby } from '../wiki/wikidataNearby';
import { wikipediaNearby } from '../wiki/wikipediaNearby';
import { matchesFilters, type NearbyQuery, type PlaceDetails, type PlaceRef, type PlacesCapabilities, type PlacesProvider } from './types';

export type SourceId = 'wikipedia' | 'wikidata' | 'nominatim' | 'overpass';
export const SOURCE_IDS: readonly SourceId[] = ['wikipedia', 'wikidata', 'nominatim', 'overpass'];
export type SourceState = 'pending' | 'ok' | 'empty' | 'failed';

export interface SourceStatus {
  id: SourceId;
  state: SourceState;
  /** Places this source delivered (after the category / radius filter). */
  count: number;
  /** The source delivered something and then failed or timed out, or some of its requests failed. */
  partial: boolean;
  /** Time to the first batch / to the end, ms since the query started. */
  firstMs: number | null;
  endMs: number | null;
  error?: string;
  /** Bonus source (Overpass): never counts towards `degraded`, the UI need not mention its failure. */
  bonus?: boolean;
}

/** `thin`: few food/cafe places came back for the radius (the UI may say so); `good`: enough, or not asked for. */
export type EverydayCoverage = 'good' | 'thin';

export interface StreamView {
  items: PlaceDetails[];
  statuses: Record<SourceId, SourceStatus>;
  /** Always set by the composite (optional so hand-built views stay valid). True when a NON-bonus source failed or only partly answered (Overpass never does this). */
  degraded?: boolean;
  everydayCoverage?: EverydayCoverage;
}
export interface StreamHandlers {
  /** A source delivered (more) places. `items` is what it just added, `view` the whole merged state. */
  onBatch?: (source: SourceId, items: PlaceDetails[], view: StreamView) => void;
  /** A source reached its end state. */
  onStatus?: (view: StreamView) => void;
  signal?: AbortSignal | undefined;
}
export type StreamResult = StreamView;

export interface SourceContext {
  signal: AbortSignal;
  emit: (items: PlaceDetails[], rejected?: readonly string[]) => void;
}
/** Resolves normally (possibly `{ partial: true }`) or throws when the source delivered nothing usable. */
export type SourceRunner = (q: NearbyQuery, ctx: SourceContext) => Promise<{ partial?: boolean } | void>;

export const DEFAULT_BUDGET_MS: Record<SourceId, number> = { wikipedia: 8_000, wikidata: 25_000, nominatim: 34_000, overpass: 8_000 };
export const BONUS_SOURCES: ReadonlySet<SourceId> = new Set<SourceId>(['overpass']);
/** After a failed Overpass attempt it is not tried again for this long; "answered recently" means within this age. */
export const OVERPASS_COOLDOWN_MS = 5 * 60_000;
export const OVERPASS_RECENT_MS = 10 * 60_000;

/** Food + cafe places expected for a search radius before the everyday coverage counts as good. */
export const expectedEveryday = (radiusM: number): number => Math.min(30, Math.round(6 + 4 * (radiusM / 1000)));
/** Pure: coverage from the merged places (before any category filter). */
export function everydayCoverageOf(places: readonly PlaceDetails[], radiusM: number, want: ReadonlySet<Category> | null): EverydayCoverage {
  if (want && !want.has('food') && !want.has('cafe')) return 'good';
  const n = places.filter((p) => p.category === 'food' || p.category === 'cafe').length;
  return n >= expectedEveryday(radiusM) ? 'good' : 'thin';
}

// ───────────── merge ─────────────

const RANK: Record<SourceId, number> = { wikidata: 4, overpass: 3, nominatim: 2, wikipedia: 1 };
export const SAME_PLACE_M = 60;

export interface SourceInput {
  source: SourceId;
  items: readonly PlaceDetails[];
  /** Wikidata ids known NOT to be places: Wikipedia pages with these ids are dropped. */
  rejected?: readonly string[];
}

interface Member {
  rank: number;
  p: PlaceDetails;
}
interface Group {
  members: Member[];
  qid: string | undefined;
}

const CELL = 0.001; // ~110 m
const cellOf = (c: LatLng): [number, number] => [Math.floor(c.lat / CELL), Math.floor((c.lng * Math.cos((c.lat * Math.PI) / 180)) / CELL)];

const sameName = (a: string, b: string): boolean => {
  const fa = foldText(a);
  const fb = foldText(b);
  return fa !== '' && (fa === fb || nameSimilarity(a, b) >= 0.85);
};

const photoKey = (url: string): string => (commonsFileFromUrl(url) ?? url).toLowerCase().replace(/_/g, ' ');

function combine(group: Group): PlaceDetails {
  const ms = group.members;
  const base = ms[0]!.p;
  const out: PlaceDetails = { ...base };
  const photos: string[] = [];
  const credits: string[] = [];
  const seen = new Set<string>();
  const types = new Set<string>();
  for (const { p } of ms) {
    p.photos.forEach((u, i) => {
      const k = photoKey(u);
      if (seen.has(k) || photos.length >= 5) return;
      seen.add(k);
      photos.push(u);
      credits.push(p.photoCredits?.[i] ?? '');
    });
    for (const t of p.providerTypes) types.add(t);
    if (!out.hours && p.hours) out.hours = p.hours;
    if (!out.website && p.website) out.website = p.website;
    if (!out.phone && p.phone) out.phone = p.phone;
    if (!out.commons && p.commons) out.commons = p.commons;
    if (!out.wikipedia && p.wikipedia) out.wikipedia = p.wikipedia;
    if (!out.address && p.address) out.address = p.address;
    if (!out.countryCode && p.countryCode) out.countryCode = p.countryCode;
    if (out.category === 'other' && p.category !== 'other') {
      out.category = p.category;
      out.visitMinutes = p.visitMinutes;
      out.indoor = p.indoor;
    }
    out.popularity = Math.max(out.popularity ?? 0, p.popularity ?? 0);
  }
  out.photos = photos;
  if (credits.some(Boolean)) out.photoCredits = credits;
  else delete out.photoCredits;
  out.providerTypes = [...types];
  if (group.qid) {
    out.wikidata = group.qid;
    out.placeId = `wd:${group.qid}`;
  }
  return out;
}

/**
 * Merge the places of all sources. Priority for the base record: Wikidata (class, label) > Overpass (tags) >
 * Nominatim > Wikipedia (description); photos are unioned (<= 5, by file), hours/website/phone from whichever has
 * them, popularity is the highest. Identity: Wikidata id, else OSM id, else same name within 60 m.
 * The id of anything with a Wikidata id is `wd:Q...` so a Wikipedia entry replaced by Wikidata keeps its identity.
 */
export function mergePlaces(inputs: readonly SourceInput[]): PlaceDetails[] {
  const rejected = new Set(inputs.flatMap((i) => i.rejected ?? []));
  const all: Member[] = [];
  for (const inp of inputs)
    for (const p of inp.items) {
      if (!p.coords || !p.name.trim()) continue;
      if (inp.source === 'wikipedia' && p.wikidata && rejected.has(p.wikidata)) continue;
      all.push({ rank: RANK[inp.source], p });
    }
  all.sort((a, b) => b.rank - a.rank);

  const groups: Group[] = [];
  const byQid = new Map<string, Group>();
  const byId = new Map<string, Group>();
  const grid = new Map<string, Group[]>();
  const near = (c: LatLng): Group[] => {
    const [a, b] = cellOf(c);
    const out: Group[] = [];
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) out.push(...(grid.get(`${a + i}:${b + j}`) ?? []));
    return out;
  };
  for (const m of all) {
    const { p } = m;
    const coords = p.coords as LatLng;
    let g: Group | undefined = (p.wikidata ? byQid.get(p.wikidata) : undefined) ?? byId.get(p.placeId);
    if (!g) g = near(coords).find((x) => x.members.some((o) => sameName(o.p.name, p.name) && haversineM(o.p.coords as LatLng, coords) <= SAME_PLACE_M));
    if (!g) {
      g = { members: [], qid: undefined };
      groups.push(g);
    }
    g.members.push(m);
    if (p.wikidata && !g.qid) {
      g.qid = p.wikidata;
      byQid.set(p.wikidata, g);
    }
    byId.set(p.placeId, g);
    const [a, b] = cellOf(coords);
    const k = `${a}:${b}`;
    const cell = grid.get(k);
    if (!cell) grid.set(k, [g]);
    else if (!cell.includes(g)) cell.push(g);
  }
  return groups.map(combine).sort((a, b) => (b.popularity ?? 0) - (a.popularity ?? 0) || a.name.localeCompare(b.name));
}

// ───────────── provider ─────────────

export interface CompositeOptions extends ProviderDeps {
  /** Details, name lookups and photos (default: a new OsmPlacesProvider). */
  osm?: OsmPlacesProvider;
  /** The OSM provider whose `nearby` runs against Overpass (default: a single-attempt one, see `budgetMs.overpass`). */
  overpass?: Pick<OsmPlacesProvider, 'nearby'>;
  /** Forwarded to the default OSM providers and the wiki sources (User-Agent in Node, never in browsers). */
  osmOptions?: Omit<OsmOptions, keyof ProviderDeps>;
  headers?: Record<string, string>;
  nominatimUserAgent?: string;
  lang?: string;
  /** Per-source wall-clock budget; a source that is not done by then ends `failed` (or `ok` + `partial`). */
  budgetMs?: Partial<Record<SourceId, number>>;
  /** Replace a source (tests). */
  runners?: Partial<Record<SourceId, SourceRunner>>;
  /** Network requests of one Discover query's Nominatim source (default 20, about 22 s). */
  nominatimMaxRequests?: number;
  /** Tuning of the photo fallback chain (tests). */
  photoFallback?: Omit<import('../photos').FallbackDeps, 'fetch'>;
}

export interface DetailsBatchOptions extends BatchOptions {
  /** Called as each place resolves, and again if a later path improves it (the UI fills in as data arrives). */
  onPlace?: (u: DetailsUpdate) => void;
  /** Nominatim reverse requests for places the wiki sources do not know (default 40; 0 = none). */
  maxNominatim?: number;
  /** `auto` (default): one short Overpass try only when a mirror answered recently; `never`; `always`. */
  overpass?: 'auto' | 'never' | 'always';
  /** Wall-clock cap of the optional Overpass try (default 10 s). */
  overpassBudgetMs?: number;
  /** Photo width in URLs (default 800). */
  width?: number;
}

export interface DetailsBatchReport extends Pick<WikiDetailsResult, 'places' | 'reports' | 'requests' | 'errors'> {
  /** What the optional Overpass attempt did. */
  overpass: 'skipped' | 'ok' | 'failed';
}

/**
 * Keep at most `limit` places, best first, but no category may take more than 45 % of them while others are
 * waiting: in a heritage city the (very notable) mosques and churches would otherwise push every café out.
 */
export function balance(sorted: readonly PlaceDetails[], limit: number): PlaceDetails[] {
  if (sorted.length <= limit) return [...sorted];
  const cap = Math.ceil(limit * 0.45);
  const count = new Map<Category, number>();
  const kept: PlaceDetails[] = [];
  const spill: PlaceDetails[] = [];
  for (const p of sorted) {
    const n = count.get(p.category) ?? 0;
    if (n < cap && kept.length < limit) {
      kept.push(p);
      count.set(p.category, n + 1);
    } else spill.push(p);
  }
  for (const p of spill) if (kept.length < limit) kept.push(p);
  return kept.sort((a, b) => (b.popularity ?? 0) - (a.popularity ?? 0) || a.name.localeCompare(b.name));
}

/** Overpass category groups, most useful first (cafés and food are what the other sources lack most). */
export const OVERPASS_GROUPS: readonly (readonly Category[])[] = [['food', 'cafe'], ['shopping'], ['nature', 'water'], ['viewpoint', 'culture'], ['activity']];

/** Photos from the wiki path are real photos of the place: say so (provenance and credit page per photo). */
export function withPhotoMeta(p: PlaceDetails): PlaceDetails {
  if (p.photoMeta || p.photos.length === 0) return p;
  const source: PhotoMeta['source'] = p.source === 'wikipedia' ? 'wikipedia' : 'wikidata';
  return { ...p, photoMeta: p.photos.map((url, i): PhotoMeta => ({ url, kind: 'photo', source, ...(p.photoCredits?.[i] ? { creditUrl: p.photoCredits[i] as string } : {}) })) };
}

const msg = (e: unknown): string => (e instanceof Error ? e.message : 'failed');
const isAbort = (e: unknown): boolean => e instanceof ProviderError && e.code === 'aborted';

export class CompositePlacesProvider implements PlacesProvider {
  readonly mock = false;
  readonly capabilities: PlacesCapabilities = OSM_CAPABILITIES;
  readonly osm: OsmPlacesProvider;
  private overpass: Pick<OsmPlacesProvider, 'nearby'>;
  private runners: Record<SourceId, SourceRunner>;
  private budget: Record<SourceId, number>;
  private deps: { fetch: typeof fetch; cache: KeyValueCache };
  private wikiHeaders: Record<string, string> | undefined;
  private userAgent: string | undefined;
  private overpassOkAt = 0;
  private overpassFailAt = 0;
  /** Photo fallbacks (Commons GeoSearch, Openverse, aerial): one instance per provider, so its caches live for the session. */
  readonly photoFallback: PhotoFallback;

  constructor(opts: CompositeOptions = {}) {
    const deps = resolveDeps(opts);
    const o = opts.osmOptions ?? {};
    this.osm = opts.osm ?? new OsmPlacesProvider({ ...o, ...deps });
    this.budget = { ...DEFAULT_BUDGET_MS, ...opts.budgetMs };
    this.overpass = opts.overpass ?? new OsmPlacesProvider({ ...o, ...deps, maxAttempts: 1, timeoutMs: this.budget.overpass });
    this.deps = deps;
    this.photoFallback = new PhotoFallback({ fetch: deps.fetch, ...(opts.photoFallback ?? {}) });
    this.wikiHeaders = opts.headers;
    this.userAgent = opts.nominatimUserAgent;
    const wd = { fetch: deps.fetch, cache: deps.cache, headers: opts.headers };
    const lang = opts.lang ?? 'en';
    this.runners = {
      wikipedia: async (q, { signal, emit }) => {
        emit(await wikipediaNearby(wd, { lat: q.lat, lng: q.lng, radiusM: q.radiusM, lang, signal }));
      },
      wikidata: async (q, { signal, emit }) => {
        const r = await wikidataNearby(wd, { lat: q.lat, lng: q.lng, radiusM: q.radiusM, lang, signal, onTier: (t) => emit(t.items, t.rejected) });
        return r.failed > 0 ? { partial: true } : undefined;
      },
      nominatim: async (q, { signal, emit }) => {
        const r = await nominatimNearby(
          { fetch: deps.fetch, cache: deps.cache, userAgent: opts.nominatimUserAgent },
          { lat: q.lat, lng: q.lng, radiusM: q.radiusM, categories: q.categories, signal, maxRequests: opts.nominatimMaxRequests, deadlineMs: Math.max(1000, this.budget.nominatim - 4000), onBatch: (items) => emit(items) },
        );
        return r.failed > 0 ? { partial: true } : undefined;
      },
      overpass: async (q, { signal, emit }) => {
        // bonus: ONE attempt (all wanted categories in one query); a mirror that just failed is left alone for a while
        if (this.overpassFailAt > this.overpassOkAt && Date.now() - this.overpassFailAt < OVERPASS_COOLDOWN_MS) return;
        const categories = q.categories && q.categories.length > 0 ? [...q.categories] : undefined;
        try {
          const items = await this.overpass.nearby({ ...q, radiusM: Math.min(q.radiusM, 10_000), limit: 200, ...(categories ? { categories } : {}) }, { signal });
          this.overpassOkAt = Date.now();
          emit(items);
        } catch (e) {
          if (!signal.aborted) this.overpassFailAt = Date.now();
          throw e;
        }
      },
      ...opts.runners,
    };
  }

  /**
   * Run all sources in parallel and merge as they arrive. Always resolves (never rejects) once every source has
   * ended or timed out, or the signal aborts. Inspect `statuses` for what failed.
   */
  async nearbyStream(q: NearbyQuery, h: StreamHandlers = {}): Promise<StreamResult> {
    const t0 = Date.now();
    const want = q.categories && q.categories.length > 0 ? new Set<Category>(q.categories) : null;
    const { categories: _categories, ...rest } = q;
    const centre = { lat: q.lat, lng: q.lng };
    const limit = Math.max(1, Math.min(q.limit ?? 300, 600));
    const inputs = new Map<SourceId, SourceInput>();
    const statuses = Object.fromEntries(
      SOURCE_IDS.map((id) => [id, { id, state: 'pending', count: 0, partial: false, firstMs: null, endMs: null, ...(BONUS_SOURCES.has(id) ? { bonus: true } : {}) } satisfies SourceStatus]),
    ) as Record<SourceId, SourceStatus>;

    const view = (): StreamView => {
      const all = mergePlaces([...inputs.values()]);
      const merged = all.filter((p) => (!want || want.has(p.category)) && matchesFilters(p, rest));
      const capped = balance(merged, limit);
      const snapshot = Object.fromEntries(SOURCE_IDS.map((id) => [id, { ...statuses[id] }])) as Record<SourceId, SourceStatus>;
      const degraded = SOURCE_IDS.some((id) => !BONUS_SOURCES.has(id) && (snapshot[id].state === 'failed' || (snapshot[id].partial && snapshot[id].state !== 'pending')));
      return { items: capped, statuses: snapshot, degraded, everydayCoverage: everydayCoverageOf(all, q.radiusM, want) };
    };
    const accept = (items: readonly PlaceDetails[]): PlaceDetails[] =>
      items.filter((p) => p.coords && haversineM(centre, p.coords) <= q.radiusM + 50 && (!want || want.has(p.category)));

    const runSource = async (id: SourceId): Promise<void> => {
      const ctl = new AbortController();
      const st = statuses[id];
      let settled = false;
      const onParent = (): void => ctl.abort();
      h.signal?.addEventListener('abort', onParent);
      const finish = (state: 'ok' | 'failed', error?: string, partial = false): void => {
        if (settled) return;
        settled = true;
        const delivered = st.count > 0;
        st.state = state === 'failed' && delivered ? 'ok' : state === 'ok' && !delivered ? 'empty' : state;
        st.partial = partial || (state === 'failed' && delivered);
        st.endMs = Date.now() - t0;
        if (error) st.error = error;
        ctl.abort(); // stops whatever the source still has in flight
        h.onStatus?.(view());
      };
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timedOut = new Promise<'timeout'>((r) => {
        timer = setTimeout(() => r('timeout'), this.budget[id]);
      });
      const aborted = new Promise<'aborted'>((r) => {
        if (h.signal?.aborted) r('aborted');
        h.signal?.addEventListener('abort', () => r('aborted'), { once: true });
      });
      const emit = (items: PlaceDetails[], rejected?: readonly string[]): void => {
        if (settled) return;
        const kept = accept(items);
        const prev = inputs.get(id);
        const next: SourceInput = { source: id, items: [...(prev?.items ?? []), ...kept], rejected: [...(prev?.rejected ?? []), ...(rejected ?? [])] };
        inputs.set(id, next);
        st.count = next.items.length;
        if (st.firstMs === null && kept.length > 0) st.firstMs = Date.now() - t0;
        h.onBatch?.(id, kept, view());
      };
      try {
        const r = await Promise.race([this.runners[id](q, { signal: ctl.signal, emit }), timedOut, aborted]);
        if (r === 'timeout') finish('failed', 'timed out', true);
        else if (r === 'aborted') finish('failed', 'cancelled');
        else finish('ok', undefined, !!r?.partial);
      } catch (e) {
        finish('failed', isAbort(e) ? 'cancelled' : msg(e));
      } finally {
        if (timer !== undefined) clearTimeout(timer);
        h.signal?.removeEventListener('abort', onParent);
      }
    };

    await Promise.all(SOURCE_IDS.map((id) => runSource(id)));
    return view();
  }

  /** All sources, awaited. Rejects only when every source failed (nothing to show). */
  async nearby(q: NearbyQuery): Promise<PlaceDetails[]> {
    const r = await this.nearbyStream(q);
    if (r.items.length === 0 && SOURCE_IDS.every((id) => BONUS_SOURCES.has(id) || r.statuses[id].state === 'failed'))
      throw new ProviderError(502, 'upstream_error', 'Wikipedia, Wikidata and OpenStreetMap are unavailable');
    return r.items;
  }

  /**
   * Picture for a place the wiki sources gave none: Commons GeoSearch (named -> photo, else nearby), Openverse
   * (distinctive names), then an aerial view. See photos/chain.ts. Cached per place for the session.
   */
  fallbackPhotos(item: PhotoItem, opts: FallbackOptions = {}): Promise<FallbackResult> {
    return this.photoFallback.resolve(item, opts);
  }

  /** Top Nominatim candidates for a name-only place (the "Review" pick); nothing is applied. */
  nameCandidates(ref: PlaceRef, limit = 5): Promise<PlaceDetails[]> {
    return this.osm.nameCandidates(ref, limit);
  }

  aerialPhoto(item: Pick<PhotoItem, 'id' | 'lat' | 'lng'>): Promise<PhotoMeta> {
    return this.photoFallback.aerial(item);
  }

  /** Keyless first (Wikidata / Wikipedia / Nominatim), see `detailsBatch`. */
  async details(ref: PlaceRef): Promise<PlaceDetails | null> {
    const [p] = await this.detailsBatch([ref], { photos: true });
    return p ?? null;
  }

  /** The user asked to try again: a mirror that failed a moment ago may be asked again right away. */
  forgetOverpassFailure(): void {
    this.overpassFailAt = 0;
  }

  /** True when an Overpass request succeeded within the last 10 minutes (the optional details attempt is worth a try). */
  get overpassRecentlyAnswered(): boolean {
    return this.overpassOkAt > 0 && Date.now() - this.overpassOkAt < OVERPASS_RECENT_MS;
  }

  /**
   * Saved places without Overpass, streamed: `opts.onPlace` fires per place as the wiki batch, then Nominatim
   * reverse, then the optional short Overpass try deliver. `photos: true` adds Commons gallery images.
   * Result order = input order; the placeholder object (`matchConfidence` 0, category `other`) = nothing matched,
   * null = no usable name/coordinates. Rejects with `aborted` when cancelled.
   */
  async detailsBatch(refs: readonly PlaceRef[], opts: DetailsBatchOptions = {}): Promise<(PlaceDetails | null)[]> {
    return (await this.detailsBatchReport(refs, opts)).places;
  }

  /** Like `detailsBatch`, plus per-ref `source` / `tried` paths and request counts (fair-use accounting). */
  async detailsBatchReport(refs: readonly PlaceRef[], opts: DetailsBatchOptions = {}): Promise<DetailsBatchReport> {
    const noReq = { sparql: 0, wikidataApi: 0, wikipedia: 0, nominatim: 0, commons: 0 };
    let wiki: WikiDetailsResult;
    try {
      wiki = await wikiDetailsBatch(
        { fetch: this.deps.fetch, cache: this.deps.cache, headers: this.wikiHeaders, userAgent: this.userAgent },
        refs,
        {
          signal: opts.signal,
          photos: opts.photos,
          width: opts.width,
          maxNominatim: opts.maxNominatim,
          onPlace: opts.onPlace,
          onProgress: opts.onProgress,
        },
      );
    } catch (e) {
      if (isAbort(e) || opts.signal?.aborted) throw e;
      // every keyless request failed: the OSM provider is the last resort (it throws when it fails too)
      const places = await this.osm.detailsBatch(refs, opts);
      return { places, reports: places.map((p) => ({ source: p?.source ?? 'none', tried: ['overpass'] as DetailsPath[], confidence: p?.matchConfidence ?? 0 })), requests: noReq, errors: [], overpass: 'ok' };
    }
    const { places, reports } = wiki;
    places.forEach((p, i) => (places[i] = p ? withPhotoMeta(p) : p));
    const emit = (i: number, final = true): void => opts.onPlace?.({ index: i, place: places[i] ?? null, report: reports[i] as DetailsReport, final });

    // name-only refs: Nominatim name search through the OSM provider (no Overpass involved)
    const nameOnly = refs.flatMap((r, i) => (places[i] === null && r.name?.trim() && !(Number.isFinite(r.lat) && Number.isFinite(r.lng)) && !/^osm:/.test(r.placeId ?? '') ? [i] : []));
    if (nameOnly.length > 0 && (opts.maxNominatim ?? 1) > 0) {
      try {
        const got = await this.osm.detailsBatch(nameOnly.map((i) => refs[i] as PlaceRef), opts.signal ? { signal: opts.signal } : {});
        nameOnly.forEach((i, j) => {
          const p = got[j] ?? null;
          if (!p) return;
          places[i] = p;
          reports[i] = { source: p.source ?? 'none', tried: ['nominatim-search'], confidence: p.matchConfidence ?? 0 };
          emit(i);
        });
      } catch (e) {
        if (isAbort(e) || opts.signal?.aborted) throw e;
      }
    }

    // optional, short, silent: only when a mirror answered recently (or the caller insists)
    let overpass: DetailsBatchReport['overpass'] = 'skipped';
    const mode = opts.overpass ?? 'auto';
    if (mode === 'always' || (mode === 'auto' && this.overpassRecentlyAnswered)) {
      const idx = refs.flatMap((r, i) => (r.name?.trim() && Number.isFinite(r.lat) && Number.isFinite(r.lng) && (places[i]?.hours ?? null) === null ? [i] : []));
      if (idx.length > 0) {
        const ctl = new AbortController();
        const onParent = (): void => ctl.abort();
        opts.signal?.addEventListener('abort', onParent, { once: true });
        const timer = setTimeout(() => ctl.abort(), opts.overpassBudgetMs ?? 10_000);
        try {
          const got = await this.osm.detailsBatch(idx.map((i) => refs[i] as PlaceRef), { signal: ctl.signal });
          this.overpassOkAt = Date.now();
          overpass = 'ok';
          idx.forEach((i, j) => {
            const o = got[j];
            if (!o || o.source !== 'osm' || (o.matchConfidence ?? 0) < 0.6) return;
            const cur = places[i];
            const merged: PlaceDetails = cur && (cur.matchConfidence ?? 0) >= 0.6 ? { ...cur } : { ...o };
            if (cur && (cur.matchConfidence ?? 0) >= 0.6) {
              if (!merged.hours && o.hours) merged.hours = o.hours;
              if (!merged.website && o.website) merged.website = o.website;
              if (!merged.phone && o.phone) merged.phone = o.phone;
              if (merged.category === 'other' && o.category !== 'other') Object.assign(merged, { category: o.category, visitMinutes: o.visitMinutes, indoor: o.indoor, providerTypes: o.providerTypes });
            }
            if (JSON.stringify(merged) === JSON.stringify(cur)) return;
            places[i] = merged;
            const r = reports[i] as DetailsReport;
            reports[i] = { source: cur && (cur.matchConfidence ?? 0) >= 0.6 ? r.source : 'osm', tried: [...r.tried, 'overpass'], confidence: Math.max(r.confidence, o.matchConfidence ?? 0) };
            emit(i);
          });
        } catch (e) {
          if (opts.signal?.aborted) throw new ProviderError(499, 'aborted', 'Request aborted');
          overpass = 'failed';
          this.overpassFailAt = Date.now();
        } finally {
          clearTimeout(timer);
          opts.signal?.removeEventListener('abort', onParent);
        }
      }
    }
    return { places, reports, requests: wiki.requests, errors: wiki.errors, overpass };
  }
  photosFor(p: Pick<PlaceDetails, 'wikidata' | 'wikipedia' | 'commons'>, width?: number): Promise<PhotoResult> {
    return this.osm.photosFor(p, width);
  }
  photoUrl(ref: string, maxWidth: number): string {
    return this.osm.photoUrl(ref, maxWidth);
  }
  photo(ref: string, maxWidth: number): Promise<Response> {
    return this.osm.photo(ref, maxWidth);
  }
}
