import { MAX_MATRIX_NODES, ProviderError } from '@detour/providers';
import type { KeyValueCache, RoutingProvider } from '@detour/providers';
import { straightLineMatrix } from '@detour/planner';
import type { LatLng, TravelMatrix } from '@detour/shared';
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
