import { describe, expect, it, vi } from 'vitest';
import { MemoryCache } from '../core';
import { OrsRouting } from './ors';
import { OsrmRouting } from './osrm';

const json = (v: unknown, status = 200): Response => new Response(JSON.stringify(v), { status });
const nodes = [
  { id: 'a', lat: 48.1, lng: 11.5 },
  { id: 'b', lat: 48.2, lng: 11.6 },
];
const asFetch = (f: unknown): typeof fetch => f as typeof fetch;

describe('OsrmRouting', () => {
  it('builds lng,lat URLs, maps null -> Infinity, is sequential and caches', async () => {
    let inflight = 0;
    let maxInflight = 0;
    const f = vi.fn(async (url: string, _i?: RequestInit) => {
      inflight++;
      maxInflight = Math.max(maxInflight, inflight);
      await new Promise((r) => setTimeout(r, 1));
      inflight--;
      return json(
        url.includes('routed-foot')
          ? { code: 'Ok', durations: [[0, null], [90, 0]], distances: [[0, null], [100, 0]] }
          : { code: 'Ok', durations: [[0, 30], [30, 0]], distances: [[0, 400], [400, 0]] },
      );
    });
    const r = new OsrmRouting({ fetch: asFetch(f), cache: new MemoryCache() });
    const m = await r.matrix(nodes);
    expect(m.ids).toEqual(['a', 'b']);
    expect(m.walkSec).toEqual([[0, Infinity], [90, 0]]);
    expect(m.walkM[0]![1]).toBe(Infinity);
    expect(m.driveSec).toEqual([[0, 30], [30, 0]]);
    const [url0] = f.mock.calls[0] as unknown as [string];
    expect(url0).toBe(
      'https://routing.openstreetmap.de/routed-foot/table/v1/driving/11.5,48.1;11.6,48.2?annotations=duration,distance',
    );
    expect(String(f.mock.calls[1]![0])).toContain('/routed-car/table/v1/driving/');
    expect(maxInflight).toBe(1);
    await r.matrix([{ id: 'x', lat: 48.100001, lng: 11.5 }, nodes[1]!]);
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('chunks big tables with sources=', async () => {
    const f = vi.fn(async (url: string, _i?: RequestInit) => {
      const src = /sources=([\d;]+)/.exec(url)?.[1]?.split(';').length ?? 60;
      const rows = Array.from({ length: src }, () => Array(60).fill(1));
      return json({ code: 'Ok', durations: rows, distances: rows });
    });
    const big = Array.from({ length: 60 }, (_, i) => ({ id: `n${i}`, lat: 10 + i / 1000, lng: 20 }));
    const m = await new OsrmRouting({ fetch: asFetch(f) }).matrix(big);
    expect(m.walkSec).toHaveLength(60);
    expect(f).toHaveBeenCalledTimes(4);
  });

  it('routes with geojson geometry flipped to lat,lng', async () => {
    const f = vi.fn(async (_u: string, _i?: RequestInit) =>
      json({
        code: 'Ok',
        routes: [{ duration: 600, distance: 800, geometry: { coordinates: [[11.5, 48.1], [11.6, 48.2]] }, legs: [{ duration: 600, distance: 800 }] }],
      }),
    );
    const r = await new OsrmRouting({ fetch: asFetch(f) }).route('walk', [[48.1, 11.5], [48.2, 11.6]]);
    expect(r).toEqual({ durationSec: 600, distanceM: 800, geometry: [[48.1, 11.5], [48.2, 11.6]], legs: [{ durationSec: 600, distanceM: 800 }] });
    expect(String(f.mock.calls[0]![0])).toContain('/routed-foot/route/v1/driving/11.5,48.1;11.6,48.2?overview=full&geometries=geojson');
  });

  it('validates and reports failures as ProviderError', async () => {
    const r = new OsrmRouting({ fetch: asFetch(async () => json({ code: 'NoRoute' })) });
    await expect(r.route('drive', [[1, 1]])).rejects.toMatchObject({ status: 400 });
    await expect(r.route('drive', [[1, 1], [2, 2]])).rejects.toMatchObject({ status: 502 });
    await expect(r.matrix([])).rejects.toMatchObject({ status: 400 });
  });
});

describe('OrsRouting', () => {
  it('needs a key', async () => {
    await expect(new OrsRouting({ apiKey: undefined }).matrix(nodes)).rejects.toMatchObject({
      status: 503,
      code: 'routing_unconfigured',
    });
  });
  it('uses the heigit host, header key, Infinity for nulls', async () => {
    const f = vi.fn(async (_u: string, _i?: RequestInit) => json({ durations: [[0, null], [5, 0]], distances: [[0, null], [6, 0]] }));
    const m = await new OrsRouting({ apiKey: 'SECRET', fetch: asFetch(f) }).matrix(nodes);
    expect(m.walkSec).toEqual([[0, Infinity], [5, 0]]);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.heigit.org/openrouteservice/v2/matrix/foot-walking');
    expect(url).not.toContain('SECRET');
    expect((init.headers as Record<string, string>).Authorization).toBe('SECRET');
  });
});

describe('OsrmRouting.pairs', () => {
  it('uses sources=/destinations= and returns only the asked cells', async () => {
    const f = vi.fn(async (url: string) => {
      const q = new URL(url).searchParams;
      const s = q.get('sources')!.split(';').length;
      const d = q.get('destinations')!.split(';').length;
      const g = (v: number): number[][] => Array.from({ length: s }, () => Array<number>(d).fill(v));
      return json({ code: 'Ok', durations: g(42), distances: g(300) });
    });
    const r = new OsrmRouting({ fetch: asFetch(f), cache: new MemoryCache() });
    const out = await r.pairs([{ from: nodes[0]!, to: nodes[1]!, walk: false, drive: true }]);
    expect(out[0]).toEqual({ walkSec: Infinity, walkM: Infinity, driveSec: 42, driveM: 300 });
    expect(f).toHaveBeenCalledTimes(1);
    expect(String(f.mock.calls[0]![0])).toContain('/routed-car/table/v1/driving/11.5,48.1;11.6,48.2?annotations=duration,distance&sources=0&destinations=1');
  });
});
