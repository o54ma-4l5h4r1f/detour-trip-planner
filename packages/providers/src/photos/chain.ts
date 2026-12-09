/**
 * Photo fallback chain for places that Wikidata / Wikipedia do not give a picture (the first step, unchanged, is done
 * by wiki/wikiDetails.ts). Cheap first, stops at the first REAL photo:
 *   2. Commons GeoSearch (one request per ~300 m cell, shared by every place in it): files naming the place within
 *      400 m -> real photo; otherwise the best photo within a category radius -> `nearby` (provisional);
 *   3. Openverse text search, only for distinctive names, accepted only on a strong name + city match -> real photo;
 *   4. Esri World Imagery tile of the spot -> `aerial` (only when `aerial` is on and nothing else was found).
 * Politeness: Commons concurrency <= 2 with a gap between requests and a pause after 429/5xx; Openverse one request
 * per place, spaced, capped per session, disabled after 401 / 429; everything cached per place for the session.
 */
import { haversineM, type Category, type LatLng, type PhotoMeta } from '@detour/shared';
import { aerialFor } from './aerial';
import { commonsMeta, geoSearchUrl, NAMED_RADIUS_M, nearbyRadiusM, parseGeoSearch, pickCommons, type CommonsImage } from './commons';
import { acceptOpenverse, isDistinctive, openverseUrl, parseOpenverse } from './openverse';

export const API_USER_AGENT = 'Detour/1.0 (static trip planner; https://o54ma-4l5h4r1f.github.io/detour-trip-planner/)';

export interface PhotoItem {
  id: string;
  name: string;
  lat: number;
  lng: number;
  category?: Category | undefined;
  city?: string | undefined;
  /** Country name (for the Openverse location check). */
  country?: string | undefined;
  /** Labels in other languages. */
  aliases?: readonly string[] | undefined;
}

export interface FallbackResult {
  photos: string[];
  photoMeta: PhotoMeta[];
  /** A source failed (network, 429): nothing is cached for it, ask again later. */
  incomplete: boolean;
  /** False while a better source is still being asked (provisional `nearby` early answer). */
  final: boolean;
}

export interface FallbackOptions {
  /** Openverse text search for distinctive names (default true). */
  openverse?: boolean;
  /** Aerial view as the last resort (default true). */
  aerial?: boolean;
  signal?: AbortSignal | undefined;
  /** Provisional answer (nearby photo) while Openverse is still being asked. */
  onUpdate?: ((r: FallbackResult) => void) | undefined;
  /** Photo width in Commons URLs (default 800). */
  width?: number;
}

export interface FallbackDeps {
  fetch?: typeof fetch;
  /** Commons requests in flight at once (default 2). */
  commonsConcurrency?: number;
  /** Minimum gap between Commons request starts (default 250 ms). */
  commonsGapMs?: number;
  /** Items queued within this window share requests (default 40 ms). */
  batchWindowMs?: number;
  /** Pause of all Commons requests after a 429 / 5xx (default 15 s). */
  commonsPauseMs?: number;
  openverseGapMs?: number;
  /** Openverse requests per session (default 40; anonymous limits are 100/min and 1000/day). */
  openverseCap?: number;
  requestTimeoutMs?: number;
  apiUserAgent?: string | null;
}

export interface FallbackStats {
  commons: number;
  openverse: number;
  aerialChecks: number;
  failed: number;
}

interface CellCover {
  c: LatLng;
  radius: number;
  images: CommonsImage[];
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const aborted = (s?: AbortSignal): boolean => !!s?.aborted;
const abortErr = (): Error => Object.assign(new Error('aborted'), { name: 'AbortError' });

const GROUP_M = 300;

export class PhotoFallback {
  readonly stats: FallbackStats = { commons: 0, openverse: 0, aerialChecks: 0, failed: 0 };
  private readonly f: typeof fetch;
  private readonly cfg: Required<Omit<FallbackDeps, 'fetch'>>;
  private covers: CellCover[] = [];
  private pending: Array<{ item: PhotoItem; resolve: (v: CommonsImage[] | null) => void; signal: AbortSignal | undefined }> = [];
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  private running = 0;
  private waiters: Array<() => void> = [];
  private lastStart = 0;
  private commonsPausedUntil = 0;
  private ovBusyUntil = 0;
  private ovChain: Promise<unknown> = Promise.resolve();
  private ovOffUntil = 0;
  private stageCache = new Map<string, Promise<Stage>>();
  private aerialCache = new Map<string, Promise<PhotoMeta>>();

  constructor(deps: FallbackDeps = {}) {
    this.f = deps.fetch ?? ((i, o) => globalThis.fetch(i, o));
    this.cfg = {
      commonsConcurrency: deps.commonsConcurrency ?? 2,
      commonsGapMs: deps.commonsGapMs ?? 250,
      batchWindowMs: deps.batchWindowMs ?? 40,
      commonsPauseMs: deps.commonsPauseMs ?? 15_000,
      openverseGapMs: deps.openverseGapMs ?? 800,
      openverseCap: deps.openverseCap ?? 40,
      requestTimeoutMs: deps.requestTimeoutMs ?? 15_000,
      apiUserAgent: deps.apiUserAgent === undefined ? API_USER_AGENT : deps.apiUserAgent,
    };
  }

  /** Forget every cached answer (a new session / "try again"). */
  reset(): void {
    this.covers = [];
    this.stageCache.clear();
    this.aerialCache.clear();
    this.commonsPausedUntil = 0;
    this.ovOffUntil = 0;
  }

  /** Aerial view of a place (cached): no lookup, only a tile of the basemap kind. */
  aerial(item: Pick<PhotoItem, 'id' | 'lat' | 'lng'>, signal?: AbortSignal): Promise<PhotoMeta> {
    let p = this.aerialCache.get(item.id);
    if (!p) {
      this.stats.aerialChecks++;
      p = aerialFor({ lat: item.lat, lng: item.lng }, this.f, signal).catch((e) => {
        this.aerialCache.delete(item.id);
        throw e;
      });
      this.aerialCache.set(item.id, p);
    }
    return p;
  }

  /** Resolve the best picture for one place. Never rejects except with AbortError. */
  async resolve(item: PhotoItem, opts: FallbackOptions = {}): Promise<FallbackResult> {
    if (!Number.isFinite(item.lat) || !Number.isFinite(item.lng)) return { photos: [], photoMeta: [], incomplete: false, final: true };
    if (aborted(opts.signal)) throw abortErr();
    const width = opts.width ?? 800;
    const mk = (metas: PhotoMeta[], incomplete: boolean, final = true): FallbackResult => ({ photos: metas.map((m) => m.url), photoMeta: metas, incomplete, final });

    const stage = await this.commonsStage(item, opts.signal, width);
    if (aborted(opts.signal)) throw abortErr();
    if (stage.named.length > 0) return mk(stage.named, false);
    let incomplete = stage.error;
    const wantOv = opts.openverse !== false && isDistinctive(item.name);
    if (wantOv && stage.nearby.length > 0) opts.onUpdate?.(mk(stage.nearby, true, false));
    if (wantOv) {
      const ov = await this.openverseStage(item, opts.signal);
      if (aborted(opts.signal)) throw abortErr();
      if (ov.meta) return mk([ov.meta], false);
      incomplete ||= ov.error;
    }
    if (stage.nearby.length > 0) return mk(stage.nearby, incomplete);
    if (opts.aerial !== false) {
      try {
        return mk([await this.aerial(item, opts.signal)], incomplete);
      } catch (e) {
        if (aborted(opts.signal)) throw abortErr();
        void e;
        incomplete = true;
      }
    }
    return mk([], incomplete);
  }

  // ───────────── Commons ─────────────

  private commonsStage(item: PhotoItem, signal: AbortSignal | undefined, width: number): Promise<Stage> {
    const key = `${item.id}|${width}`;
    const hit = this.stageCache.get(key);
    if (hit) return hit;
    const p = this.imagesAround(item, signal).then((imgs): Stage => {
      if (imgs === null) {
        this.stageCache.delete(key); // not cached: asked again later
        return { named: [], nearby: [], error: true };
      }
      const picked = pickCommons(imgs, { name: item.name, coords: { lat: item.lat, lng: item.lng }, category: item.category, aliases: item.aliases });
      return {
        named: picked.named.map((i) => commonsMeta(i, 'photo', width)),
        nearby: picked.nearby.map((i) => commonsMeta(i, 'nearby', width)),
        error: false,
      };
    });
    this.stageCache.set(key, p);
    return p;
  }

  private cover(item: PhotoItem): CellCover | undefined {
    const need = Math.max(NAMED_RADIUS_M, nearbyRadiusM(item.category));
    return this.covers.find((c) => haversineM(c.c, item) + need <= c.radius);
  }

  /** null = the request failed (not cached). */
  private imagesAround(item: PhotoItem, signal: AbortSignal | undefined): Promise<CommonsImage[] | null> {
    const have = this.cover(item);
    if (have) return Promise.resolve(have.images);
    return new Promise((resolve) => {
      this.pending.push({ item, resolve, signal });
      this.flushTimer ??= setTimeout(() => {
        this.flushTimer = undefined;
        this.flush();
      }, this.cfg.batchWindowMs);
    });
  }

  private flush(): void {
    const queue = this.pending.filter((p) => !aborted(p.signal) || (p.resolve(null), false));
    this.pending = [];
    const groups: Array<typeof queue> = [];
    for (const q of queue) {
      const g = groups.find((gr) => haversineM(gr[0]!.item, q.item) <= GROUP_M);
      if (g) g.push(q);
      else groups.push([q]);
    }
    for (const g of groups) void this.runGroup(g);
  }

  private async runGroup(g: Array<{ item: PhotoItem; resolve: (v: CommonsImage[] | null) => void; signal: AbortSignal | undefined }>): Promise<void> {
    const lat = g.reduce((s, q) => s + q.item.lat, 0) / g.length;
    const lng = g.reduce((s, q) => s + q.item.lng, 0) / g.length;
    const c = { lat, lng };
    const spread = Math.max(...g.map((q) => haversineM(c, q.item)));
    const radius = Math.min(10_000, Math.ceil(Math.max(NAMED_RADIUS_M, ...g.map((q) => nearbyRadiusM(q.item.category))) + spread + 20));
    let images: CommonsImage[] | null = null;
    const abortAll = g.every((q) => aborted(q.signal));
    if (!abortAll) {
      try {
        images = await this.commonsRequest(geoSearchUrl(c, radius), g[0]!.signal);
        this.covers.push({ c, radius, images });
      } catch {
        images = null;
      }
    }
    for (const q of g) q.resolve(images);
  }

  private async slot<T>(job: () => Promise<T>): Promise<T> {
    while (this.running >= this.cfg.commonsConcurrency) await new Promise<void>((r) => this.waiters.push(r));
    this.running++;
    try {
      const wait = Math.max(this.lastStart + this.cfg.commonsGapMs, this.commonsPausedUntil) - Date.now();
      if (wait > 0) await sleep(wait);
      this.lastStart = Date.now();
      return await job();
    } finally {
      this.running--;
      this.waiters.shift()?.();
    }
  }

  private commonsRequest(url: string, signal: AbortSignal | undefined): Promise<CommonsImage[]> {
    return this.slot(async () => {
      this.stats.commons++;
      const r = await this.get(url, signal, this.cfg.apiUserAgent ? { 'Api-User-Agent': this.cfg.apiUserAgent } : {});
      if (r.status === 429 || r.status >= 500) {
        this.commonsPausedUntil = Date.now() + this.cfg.commonsPauseMs;
        this.stats.failed++;
        throw new Error(`commons ${r.status}`);
      }
      if (!r.ok) {
        this.stats.failed++;
        throw new Error(`commons ${r.status}`);
      }
      return parseGeoSearch(await r.json());
    });
  }

  private async get(url: string, signal: AbortSignal | undefined, headers: Record<string, string>): Promise<Response> {
    const ctl = new AbortController();
    const onAbort = (): void => ctl.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => ctl.abort(), this.cfg.requestTimeoutMs);
    try {
      return await this.f(url, { signal: ctl.signal, headers: { Accept: 'application/json', ...headers } });
    } catch (e) {
      this.stats.failed++;
      throw e;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  // ───────────── Openverse ─────────────

  private openverseStage(item: PhotoItem, signal: AbortSignal | undefined): Promise<{ meta: PhotoMeta | null; error: boolean }> {
    const key = `ov|${item.id}`;
    const cached = this.stageCache.get(key) as Promise<Stage> | undefined;
    if (cached) return cached.then((s) => ({ meta: s.named[0] ?? null, error: s.error }));
    const p: Promise<Stage> = this.openverseRequest(item, signal).then((r) => {
      if (r.error) this.stageCache.delete(key);
      return { named: r.meta ? [r.meta] : [], nearby: [], error: r.error };
    });
    this.stageCache.set(key, p);
    return p.then((s) => ({ meta: s.named[0] ?? null, error: s.error }));
  }

  private openverseRequest(item: PhotoItem, signal: AbortSignal | undefined): Promise<{ meta: PhotoMeta | null; error: boolean }> {
    const run = async (): Promise<{ meta: PhotoMeta | null; error: boolean }> => {
      if (aborted(signal)) return { meta: null, error: true };
      if (Date.now() < this.ovOffUntil || this.stats.openverse >= this.cfg.openverseCap) return { meta: null, error: false };
      const wait = this.ovBusyUntil - Date.now();
      if (wait > 0) await sleep(wait);
      this.ovBusyUntil = Date.now() + this.cfg.openverseGapMs;
      this.stats.openverse++;
      try {
        const r = await this.get(openverseUrl(item.name, item.city), signal, {});
        if (r.status === 401 || r.status === 403) {
          this.ovOffUntil = Infinity;
          return { meta: null, error: false };
        }
        if (r.status === 429 || r.status >= 500) {
          const ra = Number(r.headers.get('retry-after'));
          this.ovOffUntil = Date.now() + Math.min(600_000, Number.isFinite(ra) && ra > 0 ? ra * 1000 : 120_000);
          this.stats.failed++;
          return { meta: null, error: true };
        }
        if (!r.ok) return { meta: null, error: true };
        const hits = parseOpenverse(await r.json());
        return { meta: acceptOpenverse(hits, { name: item.name, aliases: item.aliases, city: item.city, country: item.country }), error: false };
      } catch {
        return { meta: null, error: true };
      }
    };
    const next = this.ovChain.then(run, run);
    this.ovChain = next.catch(() => undefined);
    return next;
  }
}

interface Stage {
  named: PhotoMeta[];
  nearby: PhotoMeta[];
  error: boolean;
}
