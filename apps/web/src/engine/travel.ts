import { MAX_MATRIX_NODES, ProviderError, VALHALLA_MAX_KM } from '@detour/providers';
import type { KeyValueCache, PairQuery, RoutingProvider } from '@detour/providers';
import { straightLineMatrix } from '@detour/planner';
import { haversineM } from '@detour/shared';
import type { LatLng, Mode, TravelMatrix } from '@detour/shared';
import type { EngineNode } from './planInput';

/** [walkSec, driveSec, walkM, driveM]; null = the router had no finite value. */
type Cell = [number | null, number | null, number | null, number | null];

const CELL_TTL_SEC = 24 * 3600;

/** Coordinate key at 5 decimals (about 1 m); the unit all caching and de-duplication works on. */
export const coordKey5 = (c: LatLng): string => {
  const f = (n: number): string => {
    const s = (Math.round(n * 1e5) / 1e5).toFixed(5);
    return s === '-0.00000' ? '0.00000' : s;
  };
  return `${f(c.lat)},${f(c.lng)}`;
};

const fin = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v);

export interface TravelStoreOptions {
  routing: RoutingProvider;
  cache?: KeyValueCache;
  /** Max nodes per provider call (default and cap: 60, the provider limit). */
  maxNodes?: number;
  /** Retries per call after the first failure (default 2). */
  retries?: number;
  /** Base back-off in ms, doubled per retry (default 1500). */
  backoffMs?: number;
  /** After retries are exhausted no request is made for this long (default 60 s). */
  cooldownMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface RefineResult {
  matrix: TravelMatrix;
  /** Cells newly learned from the router (or from the session cache) during this call. */
  added: number;
  /** True when every pair is now real (or known unreachable). */
  complete: boolean;
}

/** A leg of the current plan: the pair and the mode it is timed in. */
export interface PlanLeg {
  fromId: string;
  toId: string;
  mode: Mode;
}

/** Every leg shown in a plan: stops' incoming legs and each day's way back. */
export function legsOfPlan(plan: { days: Array<{ stops: Array<{ legIn: PlanLeg }>; legBack: PlanLeg }> } | null): PlanLeg[] {
  if (!plan) return [];
  return plan.days.flatMap((d) => [...d.stops.map((s) => s.legIn), d.legBack]).filter((l) => l.fromId !== l.toId);
}

export interface RefinePlanOptions {
  /** The legs of the plan as it is right now; asked again before every batch (the plan may have changed). */
  legs: () => PlanLeg[];
  /** Walking limit of the trip: walking is never requested beyond what it could ever allow. */
  walkLimitMin: number;
  /** Nearest neighbours per node in the background stage (default 6). */
  k?: number;
  signal?: AbortSignal;
  /** Called after a batch that taught the store new cells. */
  onBatch?: (stage: 'plan' | 'neighbours', added: number) => void;
}

/** Pairs per provider call. The provider packs them into its own request size limits. */
const PAIRS_PER_CALL = 60;
/** Upper bound of walking speed used to rule out walks that could never fit the limit (km/h). */
const FASTEST_WALK_KMH = 6;
/** Pairs per background batch (each batch may trigger a re-time of the plan). */
const NEIGHBOUR_BATCH = 150;
/** Cells learned in the background before the plan is re-timed with them. */
const NEIGHBOUR_NOTIFY = 400;
/** Drive requests beyond this straight-line distance are never made (the router's own cap). */
const MAX_DRIVE_KM = VALHALLA_MAX_KM.drive;

/** Rank of each point along a Z-order curve over their bounding box (keeps nearby points adjacent). */
function curveRank(pts: LatLng[]): number[] {
  if (!pts.length) return [];
  const la = Math.min(...pts.map((p) => p.lat));
  const lo = Math.min(...pts.map((p) => p.lng));
  const sp = Math.max(Math.max(...pts.map((p) => p.lat)) - la, Math.max(...pts.map((p) => p.lng)) - lo) || 1;
  const spread = (v: number): number => {
    let x = v & 0xffff;
    x = (x | (x << 8)) & 0x00ff00ff;
    x = (x | (x << 4)) & 0x0f0f0f0f;
    x = (x | (x << 2)) & 0x33333333;
    return (x | (x << 1)) & 0x55555555;
  };
  const key = pts.map((p) => (spread(Math.floor(((p.lat - la) / sp) * 65535)) | (spread(Math.floor(((p.lng - lo) / sp) * 65535)) << 1)) >>> 0);
  const order = pts.map((_, i) => i).sort((x, y) => key[x]! - key[y]!);
  const rank = new Array<number>(pts.length);
  order.forEach((i, r) => (rank[i] = r));
  return rank;
}

const abortError = (): Error => {
  const e = new Error('Aborted');
  e.name = 'AbortError';
  return e;
};
export const isAbortError = (e: unknown): boolean => e instanceof Error && e.name === 'AbortError';

/**
 * Merged travel matrix: straight-line estimates overlaid with real router cells.
 * - `estimate` / `best` are synchronous and never touch the network.
 * - `refine` fetches only pairs not known yet (memory, then SessionCache), in chunks of at most
 *   `maxNodes` nodes. OsrmRouting splits big tables by rows itself; here we only keep each call
 *   inside the provider's node limit and skip pairs we already hold.
 * - Failures are silent: after retries with back-off the store stays on estimates until cooldown.
 */
export class TravelStore {
  private rows = new Map<string, Map<string, Cell>>();
  private hydrated = new Set<string>();
  private keyOf = new Map<string, string>();
  private blockedUntil = 0;
  /** `a|b` pairs a walk / a drive was requested for in this session (a null answer is then final). */
  private walkAsked = new Set<string>();
  private driveAsked = new Set<string>();
  private maxNodes: number;
  private retries: number;
  private backoffMs: number;
  private cooldownMs: number;
  private sleep: (ms: number) => Promise<void>;
  private now: () => number;
  private cache: KeyValueCache | undefined;
  private routing: RoutingProvider;
  /** Number of provider.matrix calls issued (diagnostics / tests). */
  calls = 0;

  constructor(opts: TravelStoreOptions) {
    this.routing = opts.routing;
    this.cache = opts.cache;
    this.maxNodes = Math.max(2, Math.min(opts.maxNodes ?? MAX_MATRIX_NODES, MAX_MATRIX_NODES));
    this.retries = opts.retries ?? 2;
    this.backoffMs = opts.backoffMs ?? 1500;
    this.cooldownMs = opts.cooldownMs ?? 60_000;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = opts.now ?? Date.now;
  }

  /** Straight-line matrix only. */
  estimate(nodes: EngineNode[]): TravelMatrix {
    this.remember(nodes);
    return straightLineMatrix(nodes);
  }

  /** Straight-line estimates with every real cell we hold laid over them. */
  best(nodes: EngineNode[]): TravelMatrix {
    this.remember(nodes);
    const m = straightLineMatrix(nodes);
    const keys = nodes.map((n) => coordKey5(n.coords));
    for (let i = 0; i < nodes.length; i++) {
      const row = this.rows.get(keys[i]!);
      if (!row) continue;
      for (let j = 0; j < nodes.length; j++) {
        if (i === j) continue;
        const c = row.get(keys[j]!);
        if (!c) continue;
        if (fin(c[0])) m.walkSec[i]![j] = c[0];
        if (fin(c[1])) m.driveSec[i]![j] = c[1];
        if (fin(c[2])) m.walkM[i]![j] = c[2];
        if (fin(c[3])) m.driveM[i]![j] = c[3];
        // asked for a walk and the router has none (but can drive): the planner must not walk it
        if (!fin(c[0]) && fin(c[1]) && this.walkAsked.has(`${keys[i]!}|${keys[j]!}`)) m.walkSec[i]![j] = Number.POSITIVE_INFINITY;
      }
    }
    return m;
  }

  /** Is the a to b cell real (from the router) rather than estimated? Uses the last nodes seen. */
  isReal(aId: string, bId: string): boolean {
    const a = this.keyOf.get(aId);
    const b = this.keyOf.get(bId);
    if (a === undefined || b === undefined) return false;
    if (a === b) return true;
    return this.rows.get(a)?.has(b) ?? false;
  }

  /** Real (router) value for the pair in `mode`? A leg shown from the estimate is not. */
  isRealLeg(aId: string, bId: string, mode: Mode): boolean {
    const a = this.keyOf.get(aId);
    const b = this.keyOf.get(bId);
    if (a === undefined || b === undefined) return false;
    if (a === b) return true;
    const c = this.rows.get(a)?.get(b);
    return !!c && fin(mode === 'walk' ? c[0] : c[1]);
  }

  /** How many of `legs` come from the router: all / some / none. */
  legsState(legs: PlanLeg[]): 'real' | 'partial' | 'estimated' {
    const legs2 = legs.filter((l) => l.fromId !== l.toId);
    if (!legs2.length) return 'estimated';
    const real = legs2.filter((l) => this.isRealLeg(l.fromId, l.toId, l.mode)).length;
    return real === legs2.length ? 'real' : real > 0 ? 'partial' : 'estimated';
  }

  /** Number of pairs among `nodes` still estimated. */
  missingCount(nodes: EngineNode[]): number {
    const keys = [...new Set(nodes.map((n) => coordKey5(n.coords)))];
    let n = 0;
    for (const a of keys) for (const b of keys) if (a !== b && !this.rows.get(a)?.has(b)) n++;
    return n;
  }

  async refine(nodes: EngineNode[], signal?: AbortSignal): Promise<RefineResult> {
    this.remember(nodes);
    if (signal?.aborted) throw abortError();
    const rep = new Map<string, LatLng>();
    for (const n of nodes) if (!rep.has(coordKey5(n.coords))) rep.set(coordKey5(n.coords), n.coords);
    const keys = [...rep.keys()];
    let added = await this.hydrate(keys);
    if (signal?.aborted) throw abortError();

    const has = (a: string, b: string): boolean => this.rows.get(a)?.has(b) ?? false;
    const units = this.plan(keys, has);
    for (const unit of units) {
      if (signal?.aborted) throw abortError();
      if (this.now() < this.blockedUntil) break;
      // An earlier unit (or a concurrent refine) may already have filled this one.
      if (!this.unitNeeds(unit, has)) continue;
      const res = await this.fetchUnit(unit, rep, signal);
      if (res === 'blocked') break;
      if (res === 'skip') continue;
      added += await this.merge(unit, res, has);
    }
    const matrix = this.best(nodes);
    return { matrix, added, complete: this.missingCount(nodes) === 0 };
  }

  /**
   * Proportional refinement. Instead of the full N x N grid:
   *  1. the legs of the current plan (a handful of pairs), asked again before every batch,
   *  2. then each node's k nearest neighbours and the stays, nearest first, in batches.
   * Walking is only requested for pairs a walk of the trip's limit could cover; pairs beyond the
   * router's distance cap are never requested and keep their estimate. Needs `routing.pairs`.
   */
  async refinePlan(nodes: EngineNode[], opts: RefinePlanOptions): Promise<RefineResult> {
    this.remember(nodes);
    const signal = opts.signal;
    if (signal?.aborted) throw abortError();
    const rep = new Map<string, LatLng>();
    for (const n of nodes) if (!rep.has(coordKey5(n.coords))) rep.set(coordKey5(n.coords), n.coords);
    let added = await this.hydrate([...rep.keys()]);
    if (signal?.aborted) throw abortError();
    const keyOfId = (id: string): string | undefined => this.keyOf.get(id);
    const walkKm = (opts.walkLimitMin / 60) * FASTEST_WALK_KMH;

    const wants = (a: string, b: string, walk: boolean, drive: boolean): { walk: boolean; drive: boolean } => {
      const A = rep.get(a);
      const B = rep.get(b);
      if (!A || !B || a === b) return { walk: false, drive: false };
      const km = haversineM(A, B) / 1000;
      const c = this.rows.get(a)?.get(b);
      const pk = `${a}|${b}`;
      return {
        walk: walk && km <= walkKm && !fin(c?.[0]) && !this.walkAsked.has(pk),
        drive: drive && km <= MAX_DRIVE_KM && !fin(c?.[1]) && !this.driveAsked.has(pk),
      };
    };

    // background queue in priority tiers: pairs with a stay, then each node's 3 nearest, then the rest of
    // its k nearest. Inside a tier pairs are ordered along a space-filling curve (source, then target) so
    // that a provider rectangle (sources x targets) is filled with pairs that share both ends.
    const k = opts.k ?? 6;
    const keys = [...rep.keys()];
    const stayKeys = new Set(nodes.filter((n) => n.id.startsWith('stay:')).map((n) => coordKey5(n.coords)));
    const rank = curveRank(keys.map((x) => rep.get(x)!));
    const rankOf = new Map(keys.map((x, i) => [x, rank[i]!]));
    const tierOf = new Map<string, number>();
    const enqueue = (a: string, b: string, tier: number): void => {
      if (a === b) return;
      const pk = `${a}|${b}`;
      const t = Math.min(tier, tierOf.get(pk) ?? 9);
      tierOf.set(pk, t);
    };
    for (const a of keys) {
      const near = keys
        .filter((b) => b !== a)
        .map((b) => ({ b, d: haversineM(rep.get(a)!, rep.get(b)!) }))
        .sort((x, y) => x.d - y.d);
      near.slice(0, k).forEach(({ b }, r) => {
        const t = stayKeys.has(a) || stayKeys.has(b) ? 0 : r < 3 ? 1 : 2;
        enqueue(a, b, t);
        enqueue(b, a, t);
      });
      if (stayKeys.has(a)) {
        for (const { b } of near.slice(0, Math.max(k, 10))) {
          enqueue(a, b, 0);
          enqueue(b, a, 0);
        }
      }
    }
    const queue = [...tierOf.entries()].map(([pk, tier]) => {
      const [a, b] = pk.split('|') as [string, string];
      return { a, b, tier };
    });
    queue.sort((x, y) => x.tier - y.tier || rankOf.get(x.a)! - rankOf.get(y.a)! || rankOf.get(x.b)! - rankOf.get(y.b)!);
    let qi = 0;
    let unannounced = 0;

    const batch = async (stage: 'plan' | 'neighbours', list: Array<{ a: string; b: string; walk: boolean; drive: boolean }>): Promise<boolean> => {
      for (let i = 0; i < list.length; i += PAIRS_PER_CALL) {
        const part = list.slice(i, i + PAIRS_PER_CALL);
        const q: PairQuery[] = part.map((p) => ({
          from: { id: p.a, lat: rep.get(p.a)!.lat, lng: rep.get(p.a)!.lng },
          to: { id: p.b, lat: rep.get(p.b)!.lat, lng: rep.get(p.b)!.lng },
          walk: p.walk,
          drive: p.drive,
        }));
        if (signal?.aborted) throw abortError();
        if (this.now() < this.blockedUntil) return false;
        const res = await this.requestPairs(q, signal);
        if (res === 'blocked') return false;
        // asked once per session: a null answer (or a refused request) is final, never re-asked
        for (const p of part) {
          if (p.walk) this.walkAsked.add(`${p.a}|${p.b}`);
          if (p.drive) this.driveAsked.add(`${p.a}|${p.b}`);
        }
        let n = 0;
        if (res !== 'skip') {
          const touched = new Set<string>();
          res.forEach((r, j) => {
            const p = part[j]!;
            let row = this.rows.get(p.a);
            if (!row) this.rows.set(p.a, (row = new Map()));
            const old = row.get(p.b);
            const cell: Cell = old ? [...old] : [null, null, null, null];
            const pk = `${p.a}|${p.b}`;
            if (p.walk) {
              this.walkAsked.add(pk);
              if (fin(r.walkSec)) {
                cell[0] = r.walkSec;
                cell[2] = fin(r.walkM) ? r.walkM : null;
                n++;
              }
            }
            if (p.drive) {
              this.driveAsked.add(pk);
              if (fin(r.driveSec)) {
                cell[1] = r.driveSec;
                cell[3] = fin(r.driveM) ? r.driveM : null;
                n++;
              }
            }
            row.set(p.b, cell);
            touched.add(p.a);
          });
          await this.persist(touched);
        }
        added += n;
        if (n > 0) {
          if (stage === 'plan') opts.onBatch?.(stage, n);
          else {
            // background batches re-time the plan only now and then: it must not keep changing under the user
            unannounced += n;
            if (unannounced >= NEIGHBOUR_NOTIFY) {
              opts.onBatch?.(stage, unannounced);
              unannounced = 0;
            }
          }
        }
      }
      return true;
    };

    for (let guard = 0; guard < 10_000; guard++) {
      if (signal?.aborted) throw abortError();
      if (this.now() < this.blockedUntil) break;
      // 1. legs of the plan as it is now
      const planList: Array<{ a: string; b: string; walk: boolean; drive: boolean }> = [];
      const seen = new Set<string>();
      for (const l of opts.legs()) {
        const a = keyOfId(l.fromId);
        const b = keyOfId(l.toId);
        if (a === undefined || b === undefined || seen.has(`${a}|${b}`)) continue;
        seen.add(`${a}|${b}`);
        const w = wants(a, b, l.mode === 'walk', l.mode === 'drive');
        if (w.walk || w.drive) planList.push({ a, b, ...w });
      }
      if (planList.length) {
        if (!(await batch('plan', planList))) break;
        continue;
      }
      // 2. background: next batch of neighbour pairs
      const list: Array<{ a: string; b: string; walk: boolean; drive: boolean }> = [];
      while (qi < queue.length && list.length < NEIGHBOUR_BATCH) {
        const { a, b } = queue[qi++]!;
        const w = wants(a, b, true, true);
        if (w.walk || w.drive) list.push({ a, b, ...w });
      }
      if (!list.length) break;
      if (!(await batch('neighbours', list))) break;
    }
    if (unannounced > 0) opts.onBatch?.('neighbours', unannounced);
    return { matrix: this.best(nodes), added, complete: this.missingCount(nodes) === 0 };
  }

  private async requestPairs(q: PairQuery[], signal?: AbortSignal): Promise<Awaited<ReturnType<NonNullable<RoutingProvider['pairs']>>> | 'blocked' | 'skip'> {
    const fn = this.routing.pairs?.bind(this.routing);
    if (!fn) return 'skip';
    for (let attempt = 0; ; attempt++) {
      if (signal?.aborted) throw abortError();
      try {
        this.calls++;
        return await this.raceAbort(fn(q), signal);
      } catch (e) {
        if (isAbortError(e)) throw e;
        if (e instanceof ProviderError && e.status >= 400 && e.status < 500 && e.status !== 429) return 'skip';
        if (attempt >= this.retries) {
          this.blockedUntil = this.now() + this.cooldownMs;
          return 'blocked';
        }
        await this.raceAbort(this.sleep(this.backoffMs * 2 ** attempt), signal);
      }
    }
  }

  private async persist(touched: Iterable<string>): Promise<void> {
    const cache = this.cache;
    if (!cache) return;
    for (const a of touched) {
      const obj: Record<string, Cell> = {};
      for (const [b, c] of this.rows.get(a)!) obj[b] = c;
      try {
        await cache.put(`tm:${a}`, JSON.stringify(obj), CELL_TTL_SEC);
      } catch {
        /* persistence is best effort */
      }
    }
  }

  // ───────────── internals ─────────────

  private remember(nodes: EngineNode[]): void {
    for (const n of nodes) this.keyOf.set(n.id, coordKey5(n.coords));
  }

  private async hydrate(keys: string[]): Promise<number> {
    const cache = this.cache;
    if (!cache) return 0;
    let added = 0;
    for (const k of keys) {
      if (this.hydrated.has(k)) continue;
      this.hydrated.add(k);
      let raw: string | null = null;
      try {
        raw = await cache.get(`tm:${k}`);
      } catch {
        raw = null;
      }
      if (!raw) continue;
      try {
        const obj = JSON.parse(raw) as Record<string, Cell>;
        let row = this.rows.get(k);
        if (!row) this.rows.set(k, (row = new Map()));
        for (const [col, cell] of Object.entries(obj)) {
          if (!row.has(col) && Array.isArray(cell) && cell.length === 4) {
            row.set(col, cell);
            added++;
          }
        }
      } catch {
        /* corrupt entry: ignore */
      }
    }
    return added;
  }

  /**
   * Group nodes into provider calls of <= maxNodes covering every missing pair.
   * One call when everything fits. Otherwise only "dirty" keys (those with a missing pair) are
   * paired with clean keys, so adding one place costs about ceil(clean / (max - 1)) calls, each
   * containing the new key, and never a full re-fetch.
   */
  private plan(keys: string[], has: (a: string, b: string) => boolean): string[][] {
    // Greedy vertex cover of the missing pairs: the keys with the most missing pairs are the
    // "hubs" (a new place is a hub; the old keys it lacks pairs with are not).
    const miss = new Set<string>();
    const cnt = new Map<string, number>();
    for (const a of keys) {
      for (const b of keys) {
        if (a === b || (has(a, b) && has(b, a))) continue;
        const k = a < b ? `${a}|${b}` : `${b}|${a}`;
        if (miss.has(k)) continue;
        miss.add(k);
        cnt.set(a, (cnt.get(a) ?? 0) + 1);
        cnt.set(b, (cnt.get(b) ?? 0) + 1);
      }
    }
    const dirty: string[] = [];
    while (miss.size) {
      let hub = '';
      let hc = -1;
      for (const [k, c] of cnt) if (c > hc) [hub, hc] = [k, c];
      dirty.push(hub);
      for (const m of [...miss]) {
        const [x, y] = m.split('|') as [string, string];
        if (x === hub || y === hub) {
          miss.delete(m);
          cnt.set(x, cnt.get(x)! - 1);
          cnt.set(y, cnt.get(y)! - 1);
        }
      }
      cnt.delete(hub);
    }
    const hubSet = new Set(dirty);
    const clean = keys.filter((k) => !hubSet.has(k));
    if (dirty.length === 0) return [];
    if (keys.length <= this.maxNodes) return [keys];
    const half = Math.max(1, Math.floor(this.maxNodes / 2));
    const groups: string[][] = [];
    for (let i = 0; i < dirty.length; i += half) groups.push(dirty.slice(i, i + half));
    const units: string[][] = [];
    for (const g of groups) {
      const room = this.maxNodes - g.length;
      if (clean.length === 0) units.push(g);
      for (let i = 0; i < clean.length; i += room) units.push([...g, ...clean.slice(i, i + room)]);
    }
    for (let i = 0; i < groups.length; i++) {
      for (let j = i + 1; j < groups.length; j++) units.push([...groups[i]!, ...groups[j]!]);
    }
    return units;
  }

  private unitNeeds(unit: string[], has: (a: string, b: string) => boolean): boolean {
    for (const a of unit) for (const b of unit) if (a !== b && !has(a, b)) return true;
    return false;
  }

  private async fetchUnit(
    unit: string[],
    rep: Map<string, LatLng>,
    signal?: AbortSignal,
  ): Promise<TravelMatrix | 'blocked' | 'skip'> {
    const req = unit.map((k) => ({ id: k, lat: rep.get(k)!.lat, lng: rep.get(k)!.lng }));
    for (let attempt = 0; ; attempt++) {
      if (signal?.aborted) throw abortError();
      try {
        this.calls++;
        return await this.raceAbort(this.routing.matrix(req), signal);
      } catch (e) {
        if (isAbortError(e)) throw e;
        if (e instanceof ProviderError && e.status >= 400 && e.status < 500 && e.status !== 429) return 'skip';
        if (attempt >= this.retries) {
          this.blockedUntil = this.now() + this.cooldownMs;
          return 'blocked';
        }
        await this.raceAbort(this.sleep(this.backoffMs * 2 ** attempt), signal);
      }
    }
  }

  private raceAbort<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
    if (!signal) return p;
    return new Promise<T>((resolve, reject) => {
      const onAbort = (): void => reject(abortError());
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
      p.then(
        (v) => {
          signal.removeEventListener('abort', onAbort);
          resolve(v);
        },
        (e: unknown) => {
          signal.removeEventListener('abort', onAbort);
          reject(e instanceof Error ? e : new Error(String(e)));
        },
      );
    });
  }

  /** Merge only cells we did not have; persist the touched rows. */
  private async merge(unit: string[], m: TravelMatrix, has: (a: string, b: string) => boolean): Promise<number> {
    const idx = new Map<string, number>();
    m.ids.forEach((id, i) => idx.set(id, i));
    const touched = new Set<string>();
    let added = 0;
    const n = (v: number | undefined): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    for (const a of unit) {
      const i = idx.get(a);
      if (i === undefined) continue;
      for (const b of unit) {
        const j = idx.get(b);
        if (j === undefined || a === b || has(a, b)) continue;
        let row = this.rows.get(a);
        if (!row) this.rows.set(a, (row = new Map()));
        row.set(b, [n(m.walkSec[i]?.[j]), n(m.driveSec[i]?.[j]), n(m.walkM[i]?.[j]), n(m.driveM[i]?.[j])]);
        touched.add(a);
        added++;
      }
    }
    const cache = this.cache;
    if (cache) {
      for (const a of touched) {
        const obj: Record<string, Cell> = {};
        for (const [b, c] of this.rows.get(a)!) obj[b] = c;
        try {
          await cache.put(`tm:${a}`, JSON.stringify(obj), CELL_TTL_SEC);
        } catch {
          /* persistence is best effort */
        }
      }
    }
    return added;
  }
}
