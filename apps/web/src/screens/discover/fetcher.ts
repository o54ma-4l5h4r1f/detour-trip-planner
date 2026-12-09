import { everydayCoverageOf, SOURCE_IDS, type EverydayCoverage, type KeyValueCache, type NearbyQuery, type PlaceDetails, type PlacesProvider, type SourceStatus, type StreamHandlers, type StreamView } from '@detour/providers';
import type { Category, LatLng } from '@detour/shared';
import { radiusBucket, RADIUS_BUCKETS } from './model';

export type FetchStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface FetchSnapshot {
  status: FetchStatus;
  /** Raw provider results of the best data held (also shown while the rest is loading). */
  items: PlaceDetails[];
  /** `items` are incomplete: a smaller area, or some category groups are still to come. */
  partial: boolean;
  /** When the current wait started (ms), for the elapsed counter. */
  startedAt: number | null;
  /** Automatic retries done so far. */
  attempt: number;
  /** Category groups answered / asked. */
  done: number;
  total: number;
  /** After the last attempt: categories that never answered (the rest is shown). */
  missing: Category[];
  error: string | null;
  key: string | null;
  /**
   * Multi-source providers: where each source stands (Wikipedia, Wikidata, Nominatim, Overpass). Empty for
   * providers that only have `nearby()`. Terminal (`status` ready/error) means none is `pending`.
   */
  sources: SourceStatus[];
  /** A NON-bonus source failed or answered only in part (Overpass, the bonus source, never counts). */
  degraded: boolean;
  /** `thin`: few cafés and restaurants came back for the radius; null = not known (legacy providers). */
  everydayCoverage: EverydayCoverage | null;
}

/**
 * One public Overpass query for every category at once is too heavy for a big city (`shop=*`, `sport=*`,
 * `historic=*` ...): it hits the server's runtime limit. Small groups answer much more often, the important
 * ones first, and each shows up as soon as it arrives.
 */
export const CATEGORY_GROUPS: readonly (readonly Category[])[] = [['viewpoint', 'culture'], ['food', 'cafe'], ['nature', 'water'], ['activity'], ['shopping']];

/** A provider that can report several sources as they arrive (CompositePlacesProvider). */
export type StreamingProvider = Pick<PlacesProvider, 'nearby'> & {
  nearbyStream?: (q: NearbyQuery, h?: StreamHandlers) => Promise<StreamView>;
  /** Retry means retry: the optional Overpass mirror is asked again even if it failed a moment ago. */
  forgetOverpassFailure?: () => void;
};

export interface FetcherDeps {
  provider: () => StreamingProvider;
  cache?: KeyValueCache | undefined;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Pause before a new request so a dragged slider does not fire one per tick. */
  debounceMs?: number;
  /** Waits before the automatic retries of failed groups (so at most `backoffMs.length` retries). */
  backoffMs?: readonly number[];
  /** A group that has not answered after this long is skipped (its answer is still used if it arrives later). */
  groupTimeoutMs?: number;
  groups?: readonly (readonly Category[])[];
  limit?: number;
  /** Session cache lifetime of a complete result list. */
  ttlSec?: number;
  /** Streaming providers: hard stop for the whole query (each source also has its own, shorter budget). */
  streamTimeoutMs?: number;
  /** Streaming providers: most places asked for. */
  streamLimit?: number;
}

const idle: FetchSnapshot = { status: 'idle', items: [], partial: false, startedAt: null, attempt: 0, done: 0, total: 0, missing: [], error: null, key: null, sources: [], degraded: false, everydayCoverage: null };
const cellOf = (c: LatLng): string => `${c.lat.toFixed(3)},${c.lng.toFixed(3)}`;
const msg = (e: unknown): string => (e instanceof Error ? e.message : 'The public map data service is busy.');

class Timeout extends Error {
  constructor() {
    super('The public map data service did not answer in time.');
  }
}

/**
 * Nearby results for the area around the stay, one fetch per (stay cell, radius bucket) and session, in
 * category groups. A complete larger bucket serves smaller radii; a smaller one is shown as partial while the
 * larger loads. Stale requests are ignored (the provider call cannot be cancelled: its own cache keeps the answer).
 */
export class CandidateFetcher {
  private snap: FetchSnapshot = idle;
  private subs = new Set<() => void>();
  /** Complete result lists by key. */
  private mem = new Map<string, PlaceDetails[]>();
  /** Answers received so far by key: group index -> items. */
  private parts = new Map<string, Map<number, PlaceDetails[]>>();
  /** Sources of each complete result list (streaming providers). */
  private memSources = new Map<string, { sources: SourceStatus[]; degraded: boolean; everydayCoverage: EverydayCoverage | null }>();
  private abort: AbortController | null = null;
  private token = 0;
  private last: { center: LatLng; km: number } | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private now: () => number;
  private sleep: (ms: number) => Promise<void>;
  private groups: readonly (readonly Category[])[];

  constructor(private deps: FetcherDeps) {
    this.now = deps.now ?? Date.now;
    this.sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.groups = deps.groups ?? CATEGORY_GROUPS;
  }

  getSnapshot = (): FetchSnapshot => this.snap;
  subscribe = (fn: () => void): (() => void) => {
    this.subs.add(fn);
    return () => this.subs.delete(fn);
  };
  private set(p: Partial<FetchSnapshot>): void {
    this.snap = { ...this.snap, ...p };
    for (const f of [...this.subs]) f();
  }

  private merged(parts: Map<number, PlaceDetails[]> | undefined): PlaceDetails[] {
    const seen = new Set<string>();
    const out: PlaceDetails[] = [];
    for (const i of [...(parts?.keys() ?? [])].sort((a, b) => a - b))
      for (const d of parts!.get(i)!)
        if (!seen.has(d.placeId)) {
          seen.add(d.placeId);
          out.push(d);
        }
    return out;
  }

  private metaOf(k: string): Pick<FetchSnapshot, 'sources' | 'degraded' | 'everydayCoverage'> {
    const m = this.memSources.get(k);
    if (m) return m;
    const items = this.mem.get(k);
    const km = Number(k.split('|')[1]);
    // a list served without its sources (older legacy fetch): coverage is still known from the places themselves
    return { sources: [], degraded: false, everydayCoverage: items && Number.isFinite(km) && this.groups.length > 0 ? everydayCoverageOf(items, km * 1000, null) : null };
  }

  /** A request for this area replaces the previous one. */
  request(center: LatLng, km: number): void {
    const bucket = radiusBucket(km);
    const cell = cellOf(center);
    const key = `${cell}|${bucket}`;
    if (this.snap.key === key && this.snap.status !== 'idle') return;
    this.last = { center, km };
    this.token++;
    this.abort?.abort();
    clearTimeout(this.timer);

    // a complete bucket at least as large already holds everything needed
    const cover = RADIUS_BUCKETS.filter((b) => b >= bucket).find((b) => this.mem.has(`${cell}|${b}`));
    if (cover !== undefined) {
      this.set({ status: 'ready', items: this.mem.get(`${cell}|${cover}`)!, partial: false, startedAt: null, attempt: 0, missing: [], error: null, key, done: this.groups.length, total: this.groups.length, ...this.metaOf(`${cell}|${cover}`) });
      return;
    }
    const smaller = [...RADIUS_BUCKETS].reverse().find((b) => b < bucket && this.mem.has(`${cell}|${b}`));
    const own = this.merged(this.parts.get(key));
    const keep = own.length ? own : smaller !== undefined ? this.mem.get(`${cell}|${smaller}`)! : [];
    this.set({ status: 'loading', items: keep, partial: keep.length > 0, startedAt: this.now(), attempt: 0, done: this.parts.get(key)?.size ?? 0, total: this.groups.length, missing: [], error: null, key, sources: [], degraded: false, everydayCoverage: null });
    const t = this.token;
    this.timer = setTimeout(() => void this.run(t, center, bucket, key), this.deps.debounceMs ?? 350);
  }

  /** After an error or with categories missing: ask again for what is missing, with a fresh retry budget. */
  retry(): void {
    const gaps = this.snap.missing.length > 0 || this.snap.degraded || this.snap.everydayCoverage === 'thin' || this.snap.sources.some((x) => !x.bonus && x.id !== 'overpass' && (x.state === 'failed' || x.partial));
    if (!this.last || (this.snap.status !== 'error' && !gaps)) return;
    const { center, km } = this.last;
    this.deps.provider().forgetOverpassFailure?.();
    const cell = this.snap.key?.split('|')[0];
    if (cell) for (const k of [...this.mem.keys()]) if (k.startsWith(`${cell}|`)) this.mem.delete(k);
    this.snap = { ...this.snap, key: null };
    this.request(center, km);
  }

  /** The provider changed under the cached lists (Google sign-in / sign-out): forget them and start over. */
  reset(): void {
    this.token++;
    this.abort?.abort();
    this.abort = null;
    clearTimeout(this.timer);
    this.mem.clear();
    this.parts.clear();
    this.memSources.clear();
    this.set({ ...idle });
  }

  dispose(): void {
    this.token++;
    this.abort?.abort();
    clearTimeout(this.timer);
    this.subs.clear();
  }

  /**
   * The user left Discover: stop what is in flight (sources are told to abort; answers already cached by the
   * provider make the next visit instant). An unfinished load goes back to idle so it restarts on return.
   */
  cancel(): void {
    this.token++;
    this.abort?.abort();
    this.abort = null;
    clearTimeout(this.timer);
    if (this.snap.status === 'loading') this.set({ ...idle });
  }

  private async run(t: number, center: LatLng, bucket: number, key: string): Promise<void> {
    const alive = (): boolean => this.snap.key === key;
    const prov = this.deps.provider();
    const stream = typeof prov.nearbyStream === 'function' ? prov.nearbyStream.bind(prov) : null;
    const cacheKey = `disc:nb:${stream ? 'v3' : 'v2'}:${key}`;
    try {
      const raw = await this.deps.cache?.get(cacheKey);
      if (t !== this.token) return;
      if (raw) {
        const items = JSON.parse(raw) as PlaceDetails[];
        this.mem.set(key, items);
        this.set({
          status: 'ready',
          items,
          partial: false,
          startedAt: null,
          missing: [],
          error: null,
          done: this.groups.length,
          total: this.groups.length,
          sources: [],
          degraded: false,
          everydayCoverage: stream ? everydayCoverageOf(items, bucket * 1000, null) : null,
        });
        return;
      }
    } catch {
      /* corrupt entry: fetch again */
    }
    if (stream) return this.runStream(t, center, bucket, key, stream, cacheKey);
    const parts = this.parts.get(key) ?? new Map<number, PlaceDetails[]>();
    this.parts.set(key, parts);
    let finished = false;
    let lastError: unknown = null;
    const publish = (): void => {
      if (!alive()) return;
      const items = this.merged(parts);
      const missing = finished ? this.groups.flatMap((g, i) => (parts.has(i) ? [] : [...g])) : [];
      const complete = parts.size === this.groups.length;
      if (complete) {
        this.mem.set(key, items);
        void this.deps.cache?.put(cacheKey, JSON.stringify(items), this.deps.ttlSec ?? 6 * 3600);
      }
      this.set({
        status: complete || (finished && parts.size > 0) ? 'ready' : finished ? 'error' : 'loading',
        items,
        partial: !complete,
        done: parts.size,
        total: this.groups.length,
        missing,
        startedAt: finished ? null : this.snap.startedAt,
        error: finished && parts.size === 0 ? msg(lastError) : null,
      });
    };

    const ask = (i: number): Promise<boolean> => {
      const q: NearbyQuery = { lat: center.lat, lng: center.lng, radiusM: bucket * 1000, categories: [...this.groups[i]!], limit: this.deps.limit ?? 150 };
      const call = this.deps.provider().nearby(q);
      // a late answer is still used (the provider's cache has it either way)
      void call.then(
        (items) => {
          if (!parts.has(i) && this.snap.key === key) {
            parts.set(i, items);
            publish();
          }
        },
        () => undefined,
      );
      const limit = this.deps.groupTimeoutMs ?? 50_000;
      return new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => {
          lastError = new Timeout();
          resolve(false);
        }, limit);
        call.then(
          (items) => {
            clearTimeout(timer);
            if (!parts.has(i)) parts.set(i, items);
            resolve(true);
          },
          (e: unknown) => {
            clearTimeout(timer);
            lastError = e;
            resolve(false);
          },
        );
      });
    };

    const waits = this.deps.backoffMs ?? [2500, 6000];
    for (let attempt = 0; ; attempt++) {
      for (let i = 0; i < this.groups.length; i++) {
        if (parts.has(i)) continue;
        if (t !== this.token) return;
        await ask(i);
        if (t !== this.token) return;
        publish();
      }
      const wait = waits[attempt];
      if (parts.size === this.groups.length || wait === undefined) break;
      this.set({ attempt: attempt + 1 });
      await this.sleep(wait);
      if (t !== this.token) return;
    }
    finished = true;
    publish();
  }

  /**
   * Streaming providers: every source reports on its own, places show up as soon as the first one answers, and the
   * query ALWAYS ends: each source has its own budget and `streamTimeoutMs` stops whatever is left.
   */
  private async runStream(
    t: number,
    center: LatLng,
    bucket: number,
    key: string,
    stream: NonNullable<StreamingProvider['nearbyStream']>,
    cacheKey: string,
  ): Promise<void> {
    const ac = new AbortController();
    this.abort = ac;
    const live = (): boolean => t === this.token && this.snap.key === key;
    const apply = (v: StreamView, final: boolean): void => {
      if (!live()) return;
      const sources = SOURCE_IDS.map((id) => v.statuses[id]);
      const done = sources.filter((x) => x.state !== 'pending').length;
      if (!final) {
        this.set({ status: 'loading', items: v.items, partial: true, done, total: sources.length, sources, error: null, degraded: v.degraded ?? false, everydayCoverage: v.everydayCoverage ?? null });
        return;
      }
      const hasItems = v.items.length > 0;
      // a source still pending at the end (hard stop) did not answer
      const ended = sources.map((x) => (x.state === 'pending' ? { ...x, state: 'failed' as const, error: 'timed out' } : x));
      // Overpass is a bonus source: its failure is not a failure (and never makes a return to Discover wait for it again)
      const coreFailed = ended.some((x) => !x.bonus && x.id !== 'overpass' && (x.state === 'failed' || x.partial));
      const anyFailed = coreFailed;
      const coverage = v.everydayCoverage ?? everydayCoverageOf(v.items, bucket * 1000, null);
      if (!coreFailed && hasItems) {
        this.mem.set(key, v.items);
        this.memSources.set(key, { sources: ended, degraded: false, everydayCoverage: coverage });
        // a thin everyday result is kept for the session only, so Retry really asks again
        if (coverage !== 'thin') void this.deps.cache?.put(cacheKey, JSON.stringify(v.items), this.deps.ttlSec ?? 6 * 3600);
      }
      this.set({
        status: hasItems || !anyFailed ? 'ready' : 'error',
        items: v.items,
        partial: anyFailed,
        done: sources.length,
        total: sources.length,
        sources: ended,
        degraded: coreFailed,
        everydayCoverage: coverage,
        missing: [],
        startedAt: null,
        error: hasItems || !anyFailed ? null : 'Wikipedia, Wikidata and OpenStreetMap did not answer.',
      });
    };
    let stop: () => void = () => undefined;
    const capped = new Promise<'cap'>((r) => (stop = () => r('cap')));
    const cap = setTimeout(() => {
      ac.abort();
      stop();
    }, this.deps.streamTimeoutMs ?? 45_000);
    let last: StreamView | null = null;
    try {
      const q: NearbyQuery = { lat: center.lat, lng: center.lng, radiusM: bucket * 1000, limit: this.deps.streamLimit ?? 500 };
      const res = await Promise.race([
        stream(q, {
          signal: ac.signal,
          onBatch: (_s, _items, v) => {
            last = v;
            apply(v, false);
          },
          onStatus: (v) => {
            last = v;
            apply(v, false);
          },
        }),
        capped,
      ]);
      // the hard stop wins even over a provider that ignores the abort: the last known view is final
      apply(res === 'cap' ? (last ?? { items: [], statuses: Object.fromEntries(SOURCE_IDS.map((id) => [id, { id, state: 'pending', count: 0, partial: false, firstMs: null, endMs: null }])) as StreamView['statuses'] }) : res, true);
    } catch (e) {
      if (!live()) return;
      if (last) apply(last, true);
      else this.set({ status: 'error', partial: false, startedAt: null, error: msg(e), sources: [], degraded: true });
    } finally {
      clearTimeout(cap);
      if (this.abort === ac) this.abort = null;
    }
  }
}

let shared: CandidateFetcher | null = null;
/** The app's fetcher (its memory lives for the whole session, across leaving and returning to Discover). */
export function getFetcher(make: () => CandidateFetcher): CandidateFetcher {
  return (shared ??= make());
}
/** Tests. */
export function setFetcher(f: CandidateFetcher | null): void {
  shared?.dispose();
  shared = f;
}
