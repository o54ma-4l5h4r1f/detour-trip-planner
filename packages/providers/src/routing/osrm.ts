import type { Mode, TravelMatrix } from '@detour/shared';
import { cached, ProviderError, resolveDeps, upstreamJson, type ProviderDeps } from '../core';
import { checkNodes, checkPoints, hashKey, lngLat, NO_PAIR, orInf, packPairs, ROUTING_TTL, rowsPerCall } from './shared';
import { MAX_MATRIX_NODES } from './types';
import type { PairQuery, PairResult, RouteResult, RoutingNode, RoutingProvider } from './types';

export const OSRM_FOOT = 'https://routing.openstreetmap.de/routed-foot';
export const OSRM_CAR = 'https://routing.openstreetmap.de/routed-car';

export interface OsrmOptions extends ProviderDeps {
  footBase?: string;
  carBase?: string;
}

interface OsrmTable {
  code?: string;
  durations?: (number | null)[][];
  distances?: (number | null)[][];
}
interface OsrmRoute {
  code?: string;
  routes?: {
    duration?: number;
    distance?: number;
    geometry?: { coordinates?: [number, number][] };
    legs?: { duration?: number; distance?: number }[];
  }[];
}

/**
 * Keyless OSRM v5 against the public FOSSGIS servers (CORS-enabled, usable straight from a
 * browser). Politeness: requests are strictly sequential and results cached by coords
 * rounded to 5 decimals. Both servers expose the profile as `driving` in the URL path;
 * the actual profile is chosen by the host path (routed-foot / routed-car).
 */
export class OsrmRouting implements RoutingProvider {
  private f: typeof fetch;
  private cache;
  constructor(private opts: OsrmOptions = {}) {
    const r = resolveDeps(opts);
    this.f = r.fetch;
    this.cache = r.cache;
  }

  private base(mode: Mode): string {
    return mode === 'walk' ? (this.opts.footBase ?? OSRM_FOOT) : (this.opts.carBase ?? OSRM_CAR);
  }

  private async table(mode: Mode, coords: [number, number][]): Promise<{ sec: number[][]; m: number[][] }> {
    const n = coords.length;
    const per = rowsPerCall(n);
    const path = coords.map((c) => c.join(',')).join(';');
    const sec: number[][] = [];
    const m: number[][] = [];
    for (let from = 0; from < n; from += per) {
      const count = Math.min(per, n - from);
      let url = `${this.base(mode)}/table/v1/driving/${path}?annotations=duration,distance`;
      if (count < n) url += `&sources=${Array.from({ length: count }, (_, i) => from + i).join(';')}`;
      const res = await upstreamJson<OsrmTable>(this.f, 'Routing service', url);
      if (res.code !== 'Ok' || !Array.isArray(res.durations) || !Array.isArray(res.distances)) {
        throw new ProviderError(502, 'upstream_error', 'Routing service returned an invalid response');
      }
      sec.push(...res.durations.map((r) => r.map(orInf)));
      m.push(...res.distances.map((r) => r.map(orInf)));
    }
    if (sec.length !== n || m.length !== n) {
      throw new ProviderError(502, 'upstream_error', 'Routing service returned an invalid response');
    }
    return { sec, m };
  }

  async matrix(nodes: RoutingNode[]): Promise<TravelMatrix> {
    checkNodes(nodes);
    const coords = nodes.map((n) => lngLat(n.lat, n.lng));
    // JSON cannot hold Infinity, so cache null for unreachable cells.
    const get = async (mode: Mode): Promise<{ sec: (number | null)[][]; m: (number | null)[][] }> =>
      cached(this.cache, await hashKey('osrmm', mode, coords), ROUTING_TTL, async () => {
        const t = await this.table(mode, coords);
        const enc = (g: number[][]): (number | null)[][] => g.map((r) => r.map((v) => (Number.isFinite(v) ? v : null)));
        return { sec: enc(t.sec), m: enc(t.m) };
      });
    const walk = await get('walk');
    const drive = await get('drive');
    const dec = (g: (number | null)[][]): number[][] => g.map((r) => r.map(orInf));
    return {
      ids: nodes.map((n) => n.id),
      walkSec: dec(walk.sec),
      driveSec: dec(drive.sec),
      walkM: dec(walk.m),
      driveM: dec(drive.m),
    };
  }

  /** Only the asked pairs: rectangles (`sources=` x `destinations=`) of at most 400 cells over <= 60 nodes. */
  async pairs(queries: PairQuery[]): Promise<PairResult[]> {
    const out: PairResult[] = queries.map(() => ({ ...NO_PAIR }));
    const plain = queries.map((q) => ({ from: q.from.id, to: q.to.id }));
    for (const mode of ['walk', 'drive'] as const) {
      const want = queries.flatMap((q, i) => ((mode === 'walk' ? q.walk : q.drive) && q.from.id !== q.to.id ? [i] : []));
      for (const g of packPairs(plain, want, 400, MAX_MATRIX_NODES)) {
        const nodes = new Map<string, RoutingNode>();
        for (const i of g) {
          nodes.set(queries[i]!.from.id, queries[i]!.from);
          nodes.set(queries[i]!.to.id, queries[i]!.to);
        }
        const list = [...nodes.values()];
        const at = new Map(list.map((n, k) => [n.id, k]));
        const srcIdx = [...new Set(g.map((i) => at.get(queries[i]!.from.id)!))];
        const dstIdx = [...new Set(g.map((i) => at.get(queries[i]!.to.id)!))];
        const coords = list.map((n) => lngLat(n.lat, n.lng));
        const key = await hashKey('osrmp', mode, [...srcIdx.map((k) => coords[k]!), ...dstIdx.map((k) => coords[k]!)]);
        const grid = await cached(this.cache, key, ROUTING_TTL, async () => {
          const path = coords.map((c) => c.join(',')).join(';');
          const url = `${this.base(mode)}/table/v1/driving/${path}?annotations=duration,distance&sources=${srcIdx.join(';')}&destinations=${dstIdx.join(';')}`;
          const res = await upstreamJson<OsrmTable>(this.f, 'Routing service', url);
          const d = res.durations;
          const m = res.distances;
          if (res.code !== 'Ok' || !Array.isArray(d) || !Array.isArray(m) || d.length !== srcIdx.length || m.length !== srcIdx.length) {
            throw new ProviderError(502, 'upstream_error', 'Routing service returned an invalid response');
          }
          return d.map((row, r) => row.map((v, c) => [v, m[r]?.[c] ?? null] as [number | null, number | null]));
        });
        for (const i of g) {
          const r = srcIdx.indexOf(at.get(queries[i]!.from.id)!);
          const c = dstIdx.indexOf(at.get(queries[i]!.to.id)!);
          const [sec, dist] = grid[r]?.[c] ?? [null, null];
          if (mode === 'walk') Object.assign(out[i]!, { walkSec: orInf(sec), walkM: orInf(dist) });
          else Object.assign(out[i]!, { driveSec: orInf(sec), driveM: orInf(dist) });
        }
      }
    }
    return out;
  }

  async route(mode: Mode, points: [number, number][]): Promise<RouteResult> {
    checkPoints(points);
    const coords = points.map((p) => lngLat(p[0], p[1]));
    return cached<RouteResult>(this.cache, await hashKey('osrmr', mode, coords), ROUTING_TTL, async () => {
      const path = coords.map((c) => c.join(',')).join(';');
      const res = await upstreamJson<OsrmRoute>(
        this.f,
        'Routing service',
        `${this.base(mode)}/route/v1/driving/${path}?overview=full&geometries=geojson&steps=false`,
      );
      const r = res.routes?.[0];
      const line = r?.geometry?.coordinates;
      if (res.code !== 'Ok' || !r || !Array.isArray(line) || typeof r.duration !== 'number') {
        throw new ProviderError(502, 'upstream_error', 'No route found');
      }
      return {
        durationSec: r.duration,
        distanceM: r.distance ?? 0,
        geometry: line.map((p): [number, number] => [p[1], p[0]]),
        legs: (r.legs ?? []).map((l) => ({ durationSec: l.duration ?? 0, distanceM: l.distance ?? 0 })),
      };
    });
  }
}
