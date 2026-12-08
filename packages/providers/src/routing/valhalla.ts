import type { Mode, TravelMatrix } from '@detour/shared';
import { cached, ProviderError, resolveDeps, upstreamJson, type ProviderDeps } from '../core';
import { checkNodes, checkPoints, hashKey, lngLat, orInf, ROUTING_TTL } from './shared';
import type { RouteResult, RoutingNode, RoutingProvider } from './types';

export const VALHALLA_BASE = 'https://valhalla1.openstreetmap.de';
/** Measured on the public FOSSGIS instance: sources x targets must be <= 100 per request. */
export const VALHALLA_MAX_PAIRS = 100;
/** Longest URL we send as a GET (no CORS preflight); longer requests fall back to POST. */
export const VALHALLA_MAX_GET_URL = 6000;

export interface ValhallaOptions extends ProviderDeps {
  base?: string;
  /** Pause between consecutive upstream requests (default 250 ms). */
  spacingMs?: number;
  /** Per-request timeout (default 30 s; 0 disables). */
  timeoutMs?: number;
  /** Max sources x targets per request (default 100). */
  maxPairs?: number;
  sleep?: (ms: number) => Promise<void>;
}

interface VCell {
  time?: number | null;
  distance?: number | null;
}
interface VMatrix {
  sources_to_targets?: VCell[][];
}
interface VRoute {
  trip?: {
    status?: number;
    summary?: { time?: number; length?: number };
    legs?: { shape?: string; summary?: { time?: number; length?: number } }[];
  };
}

const COSTING: Record<Mode, string> = { walk: 'pedestrian', drive: 'auto' };

/** Decode a Google-style encoded polyline (Valhalla uses precision 6) into [lat, lng][]. */
export function decodePolyline(encoded: string, precision = 6): [number, number][] {
  const f = 10 ** precision;
  const out: [number, number][] = [];
  let i = 0;
  let lat = 0;
  let lng = 0;
  const next = (): number => {
    let shift = 0;
    let result = 0;
    let b: number;
    do {
      if (i >= encoded.length) throw new ProviderError(502, 'upstream_error', 'Routing service returned an invalid shape');
      b = encoded.charCodeAt(i++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (i < encoded.length) {
    lat += next();
    lng += next();
    out.push([lat / f, lng / f]);
  }
  return out;
}

const bad = (): ProviderError => new ProviderError(502, 'upstream_error', 'Routing service returned an invalid response');

/**
 * Keyless Valhalla (FOSSGIS public instance, CORS `*`). Requests go out as GET `?json=` when the
 * URL is short (no preflight), POST otherwise. The service caps matrices at 100 pairs
 * (sources x targets), so large matrices are assembled from rectangular chunks (a subset of
 * sources against a subset of targets), strictly sequential and spaced.
 */
export class ValhallaRouting implements RoutingProvider {
  readonly name = 'valhalla';
  private f: typeof fetch;
  private cache;
  private base: string;
  private spacing: number;
  private timeout: number;
  private maxPairs: number;
  private sleep: (ms: number) => Promise<void>;
  private last = 0;
  constructor(opts: ValhallaOptions = {}) {
    const r = resolveDeps(opts);
    this.f = r.fetch;
    this.cache = r.cache;
    this.base = (opts.base ?? VALHALLA_BASE).replace(/\/+$/, '');
    this.spacing = opts.spacingMs ?? 250;
    this.timeout = opts.timeoutMs ?? 30_000;
    this.maxPairs = Math.max(1, opts.maxPairs ?? VALHALLA_MAX_PAIRS);
    this.sleep = opts.sleep ?? ((ms) => new Promise((r2) => setTimeout(r2, ms)));
  }

  private async call<T>(path: string, body: object): Promise<T> {
    // polite spacing between consecutive upstream requests
    const wait = this.last + this.spacing - Date.now();
    if (this.last > 0 && wait > 0) await this.sleep(wait);
    try {
      const json = JSON.stringify(body);
      const getUrl = `${this.base}${path}?json=${encodeURIComponent(json)}`;
      const init: RequestInit = {};
      if (this.timeout > 0 && typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal) {
        init.signal = AbortSignal.timeout(this.timeout);
      }
      if (getUrl.length <= VALHALLA_MAX_GET_URL) return await upstreamJson<T>(this.f, 'Routing service', getUrl, init);
      return await upstreamJson<T>(this.f, 'Routing service', `${this.base}${path}`, {
        ...init,
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: json,
      });
    } finally {
      this.last = Date.now();
    }
  }

  private async table(mode: Mode, pts: { lat: number; lon: number }[]): Promise<{ sec: number[][]; m: number[][] }> {
    const n = pts.length;
    const cols = Math.min(n, this.maxPairs);
    const rows = Math.max(1, Math.floor(this.maxPairs / cols));
    const sec = Array.from({ length: n }, () => Array<number>(n).fill(Infinity));
    const m = Array.from({ length: n }, () => Array<number>(n).fill(Infinity));
    for (let r0 = 0; r0 < n; r0 += rows) {
      const nr = Math.min(rows, n - r0);
      for (let c0 = 0; c0 < n; c0 += cols) {
        const nc = Math.min(cols, n - c0);
        const res = await this.call<VMatrix>('/sources_to_targets', {
          sources: pts.slice(r0, r0 + nr),
          targets: pts.slice(c0, c0 + nc),
          costing: COSTING[mode],
        });
        const g = res.sources_to_targets;
        if (!Array.isArray(g) || g.length !== nr) throw bad();
        for (let i = 0; i < nr; i++) {
          const row = g[i];
          if (!Array.isArray(row) || row.length !== nc) throw bad();
          for (let j = 0; j < nc; j++) {
            const cell = row[j];
            const t = orInf(cell?.time);
            const d = orInf(cell?.distance);
            sec[r0 + i]![c0 + j] = t;
            // distance is in km
            m[r0 + i]![c0 + j] = Number.isFinite(d) ? d * 1000 : Infinity;
          }
        }
      }
    }
    return { sec, m };
  }

  async matrix(nodes: RoutingNode[]): Promise<TravelMatrix> {
    checkNodes(nodes);
    const ll = nodes.map((n) => lngLat(n.lat, n.lng));
    const pts = ll.map(([lon, lat]) => ({ lat, lon }));
    // JSON cannot hold Infinity, so cache null for unreachable cells.
    const get = async (mode: Mode): Promise<{ sec: (number | null)[][]; m: (number | null)[][] }> =>
      cached(this.cache, await hashKey('valm', mode, ll), ROUTING_TTL, async () => {
        const t = await this.table(mode, pts);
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
    const ll = points.map((p) => lngLat(p[0], p[1]));
    return cached<RouteResult>(this.cache, await hashKey('valr', mode, ll), ROUTING_TTL, async () => {
      const res = await this.call<VRoute>('/route', {
        locations: ll.map(([lon, lat]) => ({ lat, lon })),
        costing: COSTING[mode],
        directions_type: 'none',
      });
      const trip = res.trip;
      const legs = trip?.legs;
      if (!trip || !Array.isArray(legs) || legs.length === 0 || typeof trip.summary?.time !== 'number') {
        throw new ProviderError(502, 'upstream_error', 'No route found');
      }
      const geometry: [number, number][] = [];
      for (const leg of legs) {
        const pts = decodePolyline(leg.shape ?? '');
        // consecutive legs share their junction point
        geometry.push(...(geometry.length ? pts.slice(1) : pts));
      }
      return {
        durationSec: trip.summary.time,
        distanceM: (trip.summary.length ?? 0) * 1000,
        geometry,
        legs: legs.map((l) => ({ durationSec: l.summary?.time ?? 0, distanceM: (l.summary?.length ?? 0) * 1000 })),
      };
    });
  }
}
