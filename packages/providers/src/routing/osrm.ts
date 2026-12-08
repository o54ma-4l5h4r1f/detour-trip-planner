import type { Mode, TravelMatrix } from '@detour/shared';
import { cached, ProviderError, resolveDeps, upstreamJson, type ProviderDeps } from '../core';
import { checkNodes, checkPoints, hashKey, lngLat, orInf, ROUTING_TTL, rowsPerCall } from './shared';
import type { RouteResult, RoutingNode, RoutingProvider } from './types';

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
