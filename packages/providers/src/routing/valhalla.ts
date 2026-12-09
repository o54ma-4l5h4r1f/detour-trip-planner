import type { Mode, TravelMatrix } from '@detour/shared';
import { cached, ProviderError, resolveDeps, upstreamJson, type ProviderDeps } from '../core';
import { checkNodes, checkPoints, hashKey, lngLat, NO_PAIR, orInf, packPairs, ROUTING_TTL } from './shared';
import type { PairQuery, PairResult, RouteResult, RoutingNode, RoutingProvider } from './types';

export const VALHALLA_BASE = 'https://valhalla1.openstreetmap.de';
/** Measured on the public FOSSGIS instance: sources x targets must be <= 100 per request. */
export const VALHALLA_MAX_PAIRS = 100;
/** Measured service caps on the distance between two matrix locations (pedestrian 30 km, auto 150 km). */
export const VALHALLA_MAX_KM = { walk: 29, drive: 145 };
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
  /** Largest straight-line distance between two stops the service accepts (default 30 km walk, 150 km drive). */
  maxKm?: { walk: number; drive: number };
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

const haversineKm = (a: { lat: number; lon: number }, b: { lat: number; lon: number }): number => {
  const r = Math.PI / 180;
  const h =
    Math.sin(((b.lat - a.lat) * r) / 2) ** 2 +
    Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lon - a.lon) * r) / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(h)));
};

/** Indices sorted along a Z-order curve over the bounding box (keeps nearby stops adjacent). */
function mortonOrder(pts: { lat: number; lon: number }[]): number[] {
  const lats = pts.map((p) => p.lat);
  const lons = pts.map((p) => p.lon);
  const [la, lo] = [Math.min(...lats), Math.min(...lons)];
  const sp = Math.max(Math.max(...lats) - la, Math.max(...lons) - lo) || 1;
  const spread = (v: number): number => {
    let x = v & 0xffff;
    x = (x | (x << 8)) & 0x00ff00ff;
    x = (x | (x << 4)) & 0x0f0f0f0f;
    x = (x | (x << 2)) & 0x33333333;
    return (x | (x << 1)) & 0x55555555;
  };
  const key = pts.map((p) => (spread(Math.floor(((p.lat - la) / sp) * 65535)) | (spread(Math.floor(((p.lon - lo) / sp) * 65535)) << 1)) >>> 0);
  return pts.map((_, i) => i).sort((x, y) => key[x]! - key[y]!);
}

const bad = (): ProviderError => new ProviderError(502, 'upstream_error', 'Routing service returned an invalid response');

/**
 * Keyless Valhalla (FOSSGIS public instance, CORS `*`). Requests go out as GET `?json=` when the
 * URL is short (no preflight), POST otherwise. The service caps matrices at 100 pairs
 * (sources x targets) and rejects the whole request when any pair is farther apart than 30 km
 * (pedestrian) / 150 km (auto). Large matrices are therefore assembled from ~10x10 tiles over a
 * spatial ordering; tiles containing too-far pairs are split, and pairs beyond the cap are
 * left Infinity (the engine keeps its straight-line estimate for those cells). Requests are
 * strictly sequential and spaced.
 */
export class ValhallaRouting implements RoutingProvider {
  readonly name = 'valhalla';
  private f: typeof fetch;
  private cache;
  private base: string;
  private spacing: number;
  private timeout: number;
  private maxPairs: number;
  private maxKm: { walk: number; drive: number };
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
    this.maxKm = opts.maxKm ?? VALHALLA_MAX_KM;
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
    const sec = Array.from({ length: n }, () => Array<number>(n).fill(Infinity));
    const m = Array.from({ length: n }, () => Array<number>(n).fill(Infinity));
    for (let i = 0; i < n; i++) sec[i]![i] = m[i]![i] = 0;
    const limitKm = this.maxKm[mode];
    const near = (a: number, b: number): boolean => haversineKm(pts[a]!, pts[b]!) <= limitKm;
    // Spatial order so that tiles group neighbouring stops (most far-apart pairs then share tiles).
    const order = mortonOrder(pts);
    const side = Math.max(1, Math.floor(Math.sqrt(this.maxPairs)));
    const wide = Math.max(1, Math.floor(this.maxPairs / side));

    const request = async (rows: number[], cols: number[]): Promise<void> => {
      const res = await this.call<VMatrix>('/sources_to_targets', {
        sources: rows.map((i) => pts[i]),
        targets: cols.map((i) => pts[i]),
        costing: COSTING[mode],
      });
      const g = res.sources_to_targets;
      if (!Array.isArray(g) || g.length !== rows.length) throw bad();
      for (let i = 0; i < rows.length; i++) {
        const row = g[i];
        if (!Array.isArray(row) || row.length !== cols.length) throw bad();
        for (let j = 0; j < cols.length; j++) {
          const cell = row[j];
          const d = orInf(cell?.distance);
          sec[rows[i]!]![cols[j]!] = orInf(cell?.time);
          // distance is in km
          m[rows[i]!]![cols[j]!] = Number.isFinite(d) ? d * 1000 : Infinity;
        }
      }
    };

    const fill = async (rows: number[], cols: number[]): Promise<void> => {
      let any = false;
      let all = true;
      for (const r of rows) {
        for (const c of cols) {
          if (r === c) continue;
          if (near(r, c)) any = true;
          else all = false;
        }
      }
      if (!any) return; // every pair beyond the service's distance cap: stays Infinity (engine keeps its estimate)
      if (all && rows.length * cols.length <= this.maxPairs) return request(rows, cols);
      if (rows.length === 1 && cols.length === 1) return;
      if (rows.length >= cols.length) {
        const h = Math.ceil(rows.length / 2);
        await fill(rows.slice(0, h), cols);
        await fill(rows.slice(h), cols);
      } else {
        const h = Math.ceil(cols.length / 2);
        await fill(rows, cols.slice(0, h));
        await fill(rows, cols.slice(h));
      }
    };

    for (let r0 = 0; r0 < n; r0 += side) {
      for (let c0 = 0; c0 < n; c0 += wide) {
        await fill(order.slice(r0, r0 + side), order.slice(c0, c0 + wide));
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

  async pairs(queries: PairQuery[]): Promise<PairResult[]> {
    const out: PairResult[] = queries.map(() => ({ ...NO_PAIR }));
    for (const mode of ['walk', 'drive'] as const) {
      const limitKm = this.maxKm[mode];
      const want: number[] = [];
      queries.forEach((q, i) => {
        if (!(mode === 'walk' ? q.walk : q.drive) || q.from.id === q.to.id) return;
        const a = { lat: q.from.lat, lon: q.from.lng };
        const b = { lat: q.to.lat, lon: q.to.lng };
        if (haversineKm(a, b) <= limitKm) want.push(i); // beyond the cap the service rejects the request
      });
      // callers order pairs so that neighbours are adjacent (chain order / spatial sort): rectangles pack well
      const plain = queries.map((q) => ({ from: q.from.id, to: q.to.id }));
      for (const g of packPairs(plain, want, this.maxPairs)) {
        const srcs = [...new Map(g.map((i) => [queries[i]!.from.id, queries[i]!.from])).values()];
        const tgts = [...new Map(g.map((i) => [queries[i]!.to.id, queries[i]!.to])).values()];
        const ll = (n: RoutingNode): [number, number] => lngLat(n.lat, n.lng);
        const s = srcs.map(ll);
        const t = tgts.map(ll);
        const grid = await cached(this.cache, await hashKey('valp', mode, [...s, ...t]), ROUTING_TTL, async () => {
          const res = await this.call<VMatrix>('/sources_to_targets', {
            sources: s.map(([lon, lat]) => ({ lat, lon })),
            targets: t.map(([lon, lat]) => ({ lat, lon })),
            costing: COSTING[mode],
          });
          const r = res.sources_to_targets;
          if (!Array.isArray(r) || r.length !== s.length || r.some((row) => !Array.isArray(row) || row.length !== t.length)) throw bad();
          return r.map((row) => row.map((c) => [c?.time ?? null, c?.distance ?? null] as [number | null, number | null]));
        });
        for (const i of g) {
          const a = srcs.findIndex((n) => n.id === queries[i]!.from.id);
          const b = tgts.findIndex((n) => n.id === queries[i]!.to.id);
          const [time, dist] = grid[a]?.[b] ?? [null, null];
          const sec = orInf(time);
          const m = Number.isFinite(orInf(dist)) ? orInf(dist) * 1000 : Infinity; // distance is in km
          if (mode === 'walk') Object.assign(out[i]!, { walkSec: sec, walkM: m });
          else Object.assign(out[i]!, { driveSec: sec, driveM: m });
        }
      }
    }
    return out;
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
