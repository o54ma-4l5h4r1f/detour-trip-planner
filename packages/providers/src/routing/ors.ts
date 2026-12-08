import type { Mode, TravelMatrix } from '@detour/shared';
import { cached, ProviderError, resolveDeps, upstreamJson, type ProviderDeps } from '../core';
import { checkNodes, checkPoints, hashKey, lngLat, orInf, ROUTING_TTL, rowsPerCall } from './shared';
import type { RouteResult, RoutingNode, RoutingProvider } from './types';

/** Note: api.openrouteservice.org was retired (HTTP 410) in favour of api.heigit.org. */
export const ORS_BASE = 'https://api.heigit.org/openrouteservice';

export interface OrsOptions extends ProviderDeps {
  apiKey: string | undefined;
  baseUrl?: string;
}

type Profile = 'foot-walking' | 'driving-car';
interface OrsMatrix {
  durations: (number | null)[][];
  distances: (number | null)[][];
}

/**
 * OpenRouteService routing. Needs a key. The key is sent only in the Authorization header;
 * calling this straight from a browser exposes it to the user, so prefer the worker.
 */
export class OrsRouting implements RoutingProvider {
  private f: typeof fetch;
  private cache;
  constructor(private opts: OrsOptions) {
    const r = resolveDeps(opts);
    this.f = r.fetch;
    this.cache = r.cache;
  }

  private key(): string {
    if (!this.opts.apiKey) throw new ProviderError(503, 'routing_unconfigured', 'Routing is not configured');
    return this.opts.apiKey;
  }

  private headers(key: string): Record<string, string> {
    return { Authorization: key, 'Content-Type': 'application/json', Accept: 'application/json' };
  }

  private async fetchMatrix(key: string, profile: Profile, coords: [number, number][]): Promise<OrsMatrix> {
    const n = coords.length;
    const per = rowsPerCall(n);
    const out: OrsMatrix = { durations: [], distances: [] };
    for (let from = 0; from < n; from += per) {
      const sources = Array.from({ length: Math.min(per, n - from) }, (_, i) => from + i);
      const body: Record<string, unknown> = { locations: coords, metrics: ['duration', 'distance'], units: 'm' };
      if (sources.length < n) body.sources = sources;
      const res = await upstreamJson<Partial<OrsMatrix>>(
        this.f,
        'Routing service',
        `${this.opts.baseUrl ?? ORS_BASE}/v2/matrix/${profile}`,
        { method: 'POST', headers: this.headers(key), body: JSON.stringify(body) },
      );
      if (!Array.isArray(res.durations) || !Array.isArray(res.distances)) {
        throw new ProviderError(502, 'upstream_error', 'Routing service returned an invalid response');
      }
      out.durations.push(...res.durations);
      out.distances.push(...res.distances);
    }
    if (out.durations.length !== n || out.distances.length !== n) {
      throw new ProviderError(502, 'upstream_error', 'Routing service returned an invalid response');
    }
    return out;
  }

  async matrix(nodes: RoutingNode[]): Promise<TravelMatrix> {
    checkNodes(nodes);
    const key = this.key();
    const coords = nodes.map((n) => lngLat(n.lat, n.lng));
    const get = async (profile: Profile): Promise<OrsMatrix> =>
      cached(this.cache, await hashKey('matrix', profile, coords), ROUTING_TTL, () =>
        this.fetchMatrix(key, profile, coords),
      );
    const walk = await get('foot-walking');
    const drive = await get('driving-car');
    const g = (m: (number | null)[][]): number[][] => m.map((r) => r.map(orInf));
    return {
      ids: nodes.map((n) => n.id),
      walkSec: g(walk.durations),
      driveSec: g(drive.durations),
      walkM: g(walk.distances),
      driveM: g(drive.distances),
    };
  }

  async route(mode: Mode, points: [number, number][]): Promise<RouteResult> {
    checkPoints(points);
    const key = this.key();
    const profile: Profile = mode === 'walk' ? 'foot-walking' : 'driving-car';
    const coords = points.map((p) => lngLat(p[0], p[1]));
    return cached<RouteResult>(this.cache, await hashKey('route', profile, coords), ROUTING_TTL, async () => {
      const res = await upstreamJson<{
        features?: {
          geometry?: { coordinates?: [number, number][] };
          properties?: {
            summary?: { distance?: number; duration?: number };
            segments?: { distance?: number; duration?: number }[];
          };
        }[];
      }>(this.f, 'Routing service', `${this.opts.baseUrl ?? ORS_BASE}/v2/directions/${profile}/geojson`, {
        method: 'POST',
        headers: this.headers(key),
        body: JSON.stringify({ coordinates: coords }),
      });
      const f = res.features?.[0];
      const sum = f?.properties?.summary;
      const line = f?.geometry?.coordinates;
      if (!f || !sum || !Array.isArray(line) || typeof sum.duration !== 'number') {
        throw new ProviderError(502, 'upstream_error', 'Routing service returned an invalid response');
      }
      return {
        durationSec: sum.duration,
        distanceM: sum.distance ?? 0,
        geometry: line.map((p): [number, number] => [p[1], p[0]]),
        legs: (f.properties?.segments ?? []).map((s) => ({ durationSec: s.duration ?? 0, distanceM: s.distance ?? 0 })),
      };
    });
  }
}
