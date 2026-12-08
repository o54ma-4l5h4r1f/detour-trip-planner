import type { KeyValueCache, RoutingProvider } from '@detour/providers';
import type { LatLng, Mode } from '@detour/shared';
import { coordKey5, isAbortError } from './travel';

export type LatLngTuple = [number, number];

export interface RouteGeometry {
  points: LatLngTuple[];
  /** True once the geometry came from the router; false for the placeholder shapes. */
  real: boolean;
}

export interface RouteLegRef {
  mode: Mode;
  from: LatLng;
  to: LatLng;
}

const GEOMETRY_TTL_SEC = 24 * 3600;
const r5 = (n: number): number => Math.round(n * 1e5) / 1e5;

/** The prototype's gentle quadratic curve between two points (24 segments). */
export function curve(a: LatLng, b: LatLng, steps = 24): LatLngTuple[] {
  const dx = b.lng - a.lng;
  const dy = b.lat - a.lat;
  const mx = (a.lng + b.lng) / 2 - dy * 0.14;
  const my = (a.lat + b.lat) / 2 + dx * 0.14;
  const pts: LatLngTuple[] = [];
  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    pts.push([(1 - u) ** 2 * a.lat + 2 * u * (1 - u) * my + u * u * b.lat, (1 - u) ** 2 * a.lng + 2 * u * (1 - u) * mx + u * u * b.lng]);
  }
  return pts;
}

/** Placeholder shown until real geometry arrives: straight for walks, curved for drives. */
export function fallbackGeometry(mode: Mode, from: LatLng, to: LatLng): LatLngTuple[] {
  return mode === 'walk'
    ? [
        [from.lat, from.lng],
        [to.lat, to.lng],
      ]
    : curve(from, to);
}

/** Round to 5 decimals, drop repeats, Douglas-Peucker with ~2 m tolerance. Endpoints are kept. */
export function simplify(points: LatLngTuple[], tol = 2e-5): LatLngTuple[] {
  const pts: LatLngTuple[] = [];
  for (const p of points) {
    const q: LatLngTuple = [r5(p[0]), r5(p[1])];
    const l = pts[pts.length - 1];
    if (!l || l[0] !== q[0] || l[1] !== q[1]) pts.push(q);
  }
  if (pts.length <= 2) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop()!;
    const a = pts[s]!;
    const b = pts[e]!;
    let worst = -1;
    let wi = -1;
    for (let i = s + 1; i < e; i++) {
      const p = pts[i]!;
      const dx = b[1] - a[1];
      const dy = b[0] - a[0];
      const len2 = dx * dx + dy * dy;
      const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[1] - a[1]) * dx + (p[0] - a[0]) * dy) / len2));
      const d = Math.hypot(p[1] - (a[1] + t * dx), p[0] - (a[0] + t * dy));
      if (d > worst) {
        worst = d;
        wi = i;
      }
    }
    if (worst > tol && wi > 0) {
      keep[wi] = 1;
      stack.push([s, wi], [wi, e]);
    }
  }
  return pts.filter((_, i) => keep[i] === 1);
}

export interface RouteStoreOptions {
  routing: RoutingProvider;
  cache?: KeyValueCache;
  /** Parallel provider requests (default 2). */
  concurrency?: number;
  /** After a failure the same leg is not retried for this long (default 60 s). */
  retryAfterMs?: number;
  now?: () => number;
}

/** Lazily fetched, cached, de-duplicated per-leg path geometry. */
export class RouteGeometryStore {
  private mem = new Map<string, LatLngTuple[]>();
  private inflight = new Map<string, Promise<RouteGeometry>>();
  private failedAt = new Map<string, number>();
  private queue: (() => void)[] = [];
  private running = 0;
  private concurrency: number;
  private retryAfterMs: number;
  private now: () => number;
  private routing: RoutingProvider;
  private cache: KeyValueCache | undefined;
  /** Provider route() calls issued (diagnostics / tests). */
  calls = 0;
  /** Highest number of simultaneous provider calls seen. */
  peak = 0;

  constructor(opts: RouteStoreOptions) {
    this.routing = opts.routing;
    this.cache = opts.cache;
    this.concurrency = Math.max(1, opts.concurrency ?? 2);
    this.retryAfterMs = opts.retryAfterMs ?? 60_000;
    this.now = opts.now ?? Date.now;
  }

  static key(mode: Mode, from: LatLng, to: LatLng): string {
    return `rt:${mode}:${coordKey5(from)}|${coordKey5(to)}`;
  }

  /** Synchronous: real geometry when already loaded, else the placeholder shape. */
  peek(mode: Mode, from: LatLng, to: LatLng): RouteGeometry {
    const hit = this.mem.get(RouteGeometryStore.key(mode, from, to));
    return hit ? { points: hit, real: true } : { points: fallbackGeometry(mode, from, to), real: false };
  }

  /** Fetch (or read) the geometry. Never rejects: failures resolve to the placeholder. */
  load(mode: Mode, from: LatLng, to: LatLng, signal?: AbortSignal): Promise<RouteGeometry> {
    const key = RouteGeometryStore.key(mode, from, to);
    const hit = this.mem.get(key);
    if (hit) return Promise.resolve({ points: hit, real: true });
    const failed = this.failedAt.get(key);
    if (failed !== undefined && this.now() - failed < this.retryAfterMs) return Promise.resolve(this.peek(mode, from, to));
    let p = this.inflight.get(key);
    if (!p) {
      p = this.fetchOne(key, mode, from, to, signal).finally(() => this.inflight.delete(key));
      this.inflight.set(key, p);
    }
    return p;
  }

  /** Load every leg of a day; `onUpdate` fires after each leg gets real geometry. */
  loadAll(legs: RouteLegRef[], onUpdate?: (leg: RouteLegRef, g: RouteGeometry) => void, signal?: AbortSignal): Promise<void> {
    return Promise.all(
      legs.map(async (l) => {
        const g = await this.load(l.mode, l.from, l.to, signal);
        if (g.real && !signal?.aborted) onUpdate?.(l, g);
      }),
    ).then(() => undefined);
  }

  private async fetchOne(key: string, mode: Mode, from: LatLng, to: LatLng, signal?: AbortSignal): Promise<RouteGeometry> {
    const placeholder = (): RouteGeometry => ({ points: fallbackGeometry(mode, from, to), real: false });
    if (this.cache) {
      try {
        const raw = await this.cache.get(key);
        if (raw) {
          const flat = JSON.parse(raw) as number[];
          const pts: LatLngTuple[] = [];
          for (let i = 0; i + 1 < flat.length; i += 2) pts.push([flat[i]!, flat[i + 1]!]);
          if (pts.length >= 2) {
            this.mem.set(key, pts);
            return { points: pts, real: true };
          }
        }
      } catch {
        /* ignore */
      }
    }
    await this.slot();
    try {
      if (signal?.aborted) return placeholder();
      this.calls++;
      this.peak = Math.max(this.peak, this.running);
      const r = await this.routing.route(mode, [
        [from.lat, from.lng],
        [to.lat, to.lng],
      ]);
      const pts = simplify(r.geometry);
      if (pts.length < 2) throw new Error('empty geometry');
      this.mem.set(key, pts);
      if (this.cache) {
        try {
          await this.cache.put(key, JSON.stringify(pts.flat()), GEOMETRY_TTL_SEC);
        } catch {
          /* best effort */
        }
      }
      return { points: pts, real: true };
    } catch (e) {
      if (!isAbortError(e)) this.failedAt.set(key, this.now());
      return placeholder();
    } finally {
      this.release();
    }
  }

  private slot(): Promise<void> {
    if (this.running < this.concurrency) {
      this.running++;
      return Promise.resolve();
    }
    return new Promise((r) => this.queue.push(r));
  }
  private release(): void {
    const next = this.queue.shift();
    if (next) next(); // hand the slot over (running stays the same)
    else this.running--;
  }
}
