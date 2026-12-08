/**
 * Discover candidates from several keyless public sources at once, so one broken service never empties the screen:
 *   Wikipedia GeoSearch (first paint, ~1-2 s) -> Wikidata SPARQL (famous first, ~2-8 s) -> Nominatim keyword
 *   searches (everyday places, 1 req/s) -> Overpass LAST and optional (single attempt per group, hard cap).
 * Every source has its own timeout, so the stream ALWAYS reaches a terminal state: each source ends `ok`, `empty`
 * or `failed` (`partial` when it delivered something and then failed or timed out). Results are merged by Wikidata
 * id, OSM id, then normalised name within 60 m, preferring the richer record. details()/photos delegate to the
 * OSM provider; photos already in hand (Wikidata image, Wikipedia thumbnail) are used without a request.
 */
import { haversineM, type Category, type LatLng } from '@detour/shared';
import { ProviderError, resolveDeps, type ProviderDeps } from '../core';
import { foldText, nameSimilarity } from '../osm/match';
import { OSM_CAPABILITIES, OsmPlacesProvider, type BatchOptions, type OsmOptions } from '../osm/OsmPlacesProvider';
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
}

export interface StreamView {
  items: PlaceDetails[];
  statuses: Record<SourceId, SourceStatus>;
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

export const DEFAULT_BUDGET_MS: Record<SourceId, number> = { wikipedia: 8_000, wikidata: 25_000, nominatim: 30_000, overpass: 20_000 };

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

const msg = (e: unknown): string => (e instanceof Error ? e.message : 'failed');
const isAbort = (e: unknown): boolean => e instanceof ProviderError && e.code === 'aborted';

export class CompositePlacesProvider implements PlacesProvider {
  readonly mock = false;
  readonly capabilities: PlacesCapabilities = OSM_CAPABILITIES;
  readonly osm: OsmPlacesProvider;
  private overpass: Pick<OsmPlacesProvider, 'nearby'>;
  private runners: Record<SourceId, SourceRunner>;
  private budget: Record<SourceId, number>;

  constructor(opts: CompositeOptions = {}) {
    const deps = resolveDeps(opts);
    const o = opts.osmOptions ?? {};
    this.osm = opts.osm ?? new OsmPlacesProvider({ ...o, ...deps });
    this.overpass = opts.overpass ?? new OsmPlacesProvider({ ...o, ...deps, maxAttempts: 1, timeoutMs: DEFAULT_BUDGET_MS.overpass });
    this.budget = { ...DEFAULT_BUDGET_MS, ...opts.budgetMs };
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
          { lat: q.lat, lng: q.lng, radiusM: q.radiusM, categories: q.categories, signal, onBatch: (items) => emit(items) },
        );
        return r.failed > 0 ? { partial: true } : undefined;
      },
      overpass: async (q, { signal, emit }) => {
        const want = q.categories && q.categories.length > 0 ? new Set(q.categories) : null;
        const groups = OVERPASS_GROUPS.map((g) => g.filter((c) => !want || want.has(c))).filter((g) => g.length > 0);
        let ok = 0;
        let last: unknown = null;
        for (const categories of groups) {
          if (signal.aborted) break;
          try {
            emit(await this.overpass.nearby({ ...q, radiusM: Math.min(q.radiusM, 10_000), categories: [...categories] }, { signal }));
            ok++;
          } catch (e) {
            last = e;
          }
        }
        if (groups.length > 0 && ok === 0) throw last instanceof Error ? last : new ProviderError(502, 'upstream_error', 'Overpass is unavailable');
        return ok < groups.length ? { partial: true } : undefined;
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
      SOURCE_IDS.map((id) => [id, { id, state: 'pending', count: 0, partial: false, firstMs: null, endMs: null } satisfies SourceStatus]),
    ) as Record<SourceId, SourceStatus>;

    const view = (): StreamView => {
      const merged = mergePlaces([...inputs.values()])
        .filter((p) => (!want || want.has(p.category)) && matchesFilters(p, rest));
      const capped = balance(merged, limit);
      return { items: capped, statuses: Object.fromEntries(SOURCE_IDS.map((id) => [id, { ...statuses[id] }])) as Record<SourceId, SourceStatus> };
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
    if (r.items.length === 0 && SOURCE_IDS.every((id) => r.statuses[id].state === 'failed'))
      throw new ProviderError(502, 'upstream_error', 'Wikipedia, Wikidata and OpenStreetMap are unavailable');
    return r.items;
  }

  details(ref: PlaceRef): Promise<PlaceDetails | null> {
    return this.osm.details(ref);
  }
  /** Background enrichment of saved places keeps using the OSM provider's batched matching. */
  detailsBatch(refs: readonly PlaceRef[], opts?: BatchOptions): Promise<(PlaceDetails | null)[]> {
    return this.osm.detailsBatch(refs, opts);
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
