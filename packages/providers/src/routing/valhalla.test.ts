import { describe, expect, it, vi } from 'vitest';
import { MemoryCache, ProviderError } from '../core';
import { decodePolyline, ValhallaRouting } from './valhalla';

const json = (v: unknown, status = 200): Response => new Response(JSON.stringify(v), { status });
const asFetch = (f: unknown): typeof fetch => f as typeof fetch;
const nodes = [
  { id: 'a', lat: 48.1, lng: 11.5 },
  { id: 'b', lat: 48.2, lng: 11.6 },
];
const mk = (f: unknown, o: object = {}): ValhallaRouting =>
  new ValhallaRouting({ fetch: asFetch(f), cache: new MemoryCache(), spacingMs: 0, ...o });
const bodyOf = (url: string): { sources: unknown[]; targets: unknown[]; costing: string } =>
  JSON.parse(decodeURIComponent(url.split('?json=')[1]!));

describe('decodePolyline', () => {
  it('decodes a precision-6 vector', () => {
    expect(decodePolyline('urae|A_o`kCcfCsbsAxykx|Cs`l}zG')).toEqual([
      [48.858427, 2.294528],
      [48.860589, 2.337594],
      [-33.8688, 151.2093],
    ]);
  });
  it('decodes the classic precision-5 vector', () => {
    expect(decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@', 5)).toEqual([
      [38.5, -120.2],
      [40.7, -120.95],
      [43.252, -126.453],
    ]);
  });
  it('rejects truncated input', () => {
    expect(() => decodePolyline('_p~iF~ps|')).toThrow(ProviderError);
  });
});

describe('ValhallaRouting.matrix', () => {
  it('parses cells, converts km to m, maps null to Infinity, uses GET and costings in order', async () => {
    const f = vi.fn(async (url: string) =>
      json({
        sources_to_targets: bodyOf(url).costing === 'pedestrian'
          ? [[{ time: 0, distance: 0 }, { time: null, distance: null }], [{ time: 90, distance: 0.1234 }, { time: 0, distance: 0 }]]
          : [[{ time: 0, distance: 0 }, { time: 30, distance: 0.4 }], [{ time: 30, distance: 0.4 }, { time: 0, distance: 0 }]],
      }),
    );
    const m = await mk(f).matrix(nodes);
    expect(m.ids).toEqual(['a', 'b']);
    expect(m.walkSec).toEqual([[0, Infinity], [90, 0]]);
    expect(m.walkM[1]![0]).toBeCloseTo(123.4);
    expect(m.walkM[0]![1]).toBe(Infinity);
    expect(m.driveSec).toEqual([[0, 30], [30, 0]]);
    expect(m.driveM[0]![1]).toBeCloseTo(400);
    expect(f).toHaveBeenCalledTimes(2);
    const u0 = f.mock.calls[0]![0] as string;
    expect(u0.startsWith('https://valhalla1.openstreetmap.de/sources_to_targets?json=')).toBe(true);
    expect(bodyOf(u0)).toEqual({
      sources: [{ lat: 48.1, lon: 11.5 }, { lat: 48.2, lon: 11.6 }],
      targets: [{ lat: 48.1, lon: 11.5 }, { lat: 48.2, lon: 11.6 }],
      costing: 'pedestrian',
    });
    expect(bodyOf(f.mock.calls[1]![0] as string).costing).toBe('auto');
  });

  it('assembles rectangular chunks under the pair limit, sequentially', async () => {
    const n = 25; // 10x10 tiles -> 3x3 tiles per mode
    const big = Array.from({ length: n }, (_, i) => ({ id: `n${i}`, lat: 10 + i / 1000, lng: 20 }));
    let inflight = 0;
    let max = 0;
    const f = vi.fn(async (url: string) => {
      inflight++;
      max = Math.max(max, inflight);
      const b = bodyOf(url);
      expect(b.sources.length * b.targets.length).toBeLessThanOrEqual(100);
      await new Promise((r) => setTimeout(r, 1));
      inflight--;
      const lat = (p: unknown): number => (p as { lat: number }).lat;
      return json({
        sources_to_targets: b.sources.map((s) =>
          b.targets.map((t) => ({ time: Math.round(Math.abs(lat(s) - lat(t)) * 1e5), distance: 1 })),
        ),
      });
    });
    const m = await mk(f).matrix(big);
    expect(f).toHaveBeenCalledTimes(18);
    expect(max).toBe(1);
    for (const [i, j] of [[0, 24], [24, 0], [7, 13], [20, 3]] as const) {
      expect(m.walkSec[i]![j]).toBe(Math.round(Math.abs(i - j) * 100));
    }
    expect(m.walkSec).toHaveLength(n);
    expect(m.driveM[24]![24]).toBe(1000);
  });

  it('never requests pairs beyond the distance cap and leaves them Infinity', async () => {
    const far = [
      { id: 'a', lat: 41.0, lng: 28.9 },
      { id: 'b', lat: 41.01, lng: 28.91 },
      { id: 'c', lat: 38.64, lng: 34.83 }, // ~ 600 km away
    ];
    const f = vi.fn(async (url: string) => {
      const b = bodyOf(url);
      const lat = (p: unknown): number => (p as { lat: number }).lat;
      for (const p of [...b.sources, ...b.targets]) expect(lat(p)).toBeGreaterThan(40);
      return json({ sources_to_targets: b.sources.map(() => b.targets.map(() => ({ time: 60, distance: 0.05 }))) });
    });
    const m = await mk(f).matrix(far);
    expect(m.walkSec[0]![1]).toBe(60);
    expect(m.walkSec[0]![2]).toBe(Infinity);
    expect(m.driveSec[2]![0]).toBe(Infinity);
    expect(m.walkSec[2]![2]).toBe(0);
  });

  it('splits targets too when one dimension exceeds the limit', async () => {
    const f = vi.fn(async (url: string) => {
      const b = bodyOf(url);
      return json({ sources_to_targets: b.sources.map(() => b.targets.map(() => ({ time: 1, distance: 0.001 }))) });
    });
    const m = await mk(f, { maxPairs: 4 }).matrix([...nodes, { id: 'c', lat: 48.3, lng: 11.7 }]);
    expect(m.walkSec.every((r, i) => r.every((v, j) => (i === j || v === 1)))).toBe(true);
    for (const c of f.mock.calls) {
      const b = bodyOf(c[0] as string);
      expect(b.sources.length * b.targets.length).toBeLessThanOrEqual(4);
    }
  });

  it('spaces consecutive requests', async () => {
    const sleep = vi.fn(async () => {});
    const f = vi.fn(async () => json({ sources_to_targets: [[{ time: 0, distance: 0 }, { time: 1, distance: 0 }], [{ time: 1, distance: 0 }, { time: 0, distance: 0 }]] }));
    await mk(f, { spacingMs: 10_000, sleep }).matrix(nodes);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it('switches to POST for long requests', async () => {
    const big = Array.from({ length: 100 }, (_, i) => ({ id: `n${i}`, lat: 10.12345 + i / 1000, lng: 20.12345 }));
    const f = vi.fn(async (u: string, init?: RequestInit) => {
      const b = (init?.body ? JSON.parse(String(init.body)) : bodyOf(u)) as { sources: unknown[]; targets: unknown[] };
      return json({ sources_to_targets: b.sources.map(() => b.targets.map(() => ({ time: 1, distance: 1 }))) });
    });
    await mk(f).matrix(big.slice(0, 2)); // short -> GET
    expect(f.mock.calls[0]![1]!.method).toBeUndefined();
    f.mockClear();
    const r = mk(f, { maxPairs: 100_000 });
    await r.matrix(big.slice(0, 60)).catch(() => {});
    const init = f.mock.calls[0]![1]!;
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['content-type']).toBe('application/json');
    expect(String(f.mock.calls[0]![0])).toBe('https://valhalla1.openstreetmap.de/sources_to_targets');
  });

  it('caches by rounded coords and surfaces upstream failures', async () => {
    const f = vi.fn(async () => json({ sources_to_targets: [[{ time: 0, distance: 0 }, { time: 5, distance: 0.01 }], [{ time: 5, distance: 0.01 }, { time: 0, distance: 0 }]] }));
    const r = mk(f);
    await r.matrix(nodes);
    await r.matrix([{ id: 'x', lat: 48.100001, lng: 11.5 }, nodes[1]!]);
    expect(f).toHaveBeenCalledTimes(2);
    await expect(mk(async () => json({}, 500)).matrix(nodes)).rejects.toBeInstanceOf(ProviderError);
    await expect(mk(async () => json({ sources_to_targets: [] })).matrix(nodes)).rejects.toBeInstanceOf(ProviderError);
    await expect(mk(async () => { throw new TypeError('x'); }).matrix(nodes)).rejects.toBeInstanceOf(ProviderError);
  });
});

describe('ValhallaRouting.route', () => {
  it('decodes shapes, joins legs, converts units', async () => {
    const f = vi.fn(async (url: string) => {
      expect(bodyOf(url)).toMatchObject({ costing: 'auto', directions_type: 'none' });
      return json({
        trip: {
          summary: { time: 700, length: 8.5 },
          legs: [
            { shape: 'urae|A_o`kCcfCsbsA', summary: { time: 300, length: 3.5 } },
            { shape: 'yyee|AsrtmCxykx|Cs`l}zG', summary: { time: 400, length: 5 } },
          ],
        },
      });
    });
    const r = await mk(f).route('drive', [[48.858427, 2.294528], [48.860589, 2.337594], [-33.8688, 151.2093]]);
    expect(r.durationSec).toBe(700);
    expect(r.distanceM).toBe(8500);
    expect(r.legs).toEqual([{ durationSec: 300, distanceM: 3500 }, { durationSec: 400, distanceM: 5000 }]);
    expect(r.geometry).toEqual([[48.858427, 2.294528], [48.860589, 2.337594], [-33.8688, 151.2093]]);
    // cache hit
    await mk(f).route('drive', [[48.858427, 2.294528], [48.860589, 2.337594]]);
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('uses pedestrian for walk, rejects bad input and missing trips', async () => {
    const f = vi.fn(async (url: string) => json({ trip: { summary: { time: 1, length: 0.001 }, legs: [{ shape: '', summary: {} }], _c: bodyOf(url).costing } }));
    const r = mk(f);
    await r.route('walk', [[1, 1], [1.001, 1]]);
    expect(decodeURIComponent(String(f.mock.calls[0]![0]))).toContain('"costing":"pedestrian"');
    await expect(r.route('walk', [[1, 1]])).rejects.toMatchObject({ status: 400 });
    await expect(mk(async () => json({ error: 'x' }, 200)).route('walk', [[1, 1], [2, 2]])).rejects.toBeInstanceOf(ProviderError);
  });
});

describe('ValhallaRouting.pairs', () => {
  const at = (i: number): { id: string; lat: number; lng: number } => ({ id: `n${i}`, lat: 48.1 + i * 0.01, lng: 11.5 });
  it('packs a chain of legs into <=100-cell rectangles and times only the asked pairs/modes', async () => {
    const f = vi.fn(async (url: string) => {
      const b = bodyOf(url);
      return json({ sources_to_targets: b.sources.map(() => b.targets.map(() => ({ time: 60, distance: 0.5 }))) });
    });
    const chain = Array.from({ length: 25 }, (_, i) => ({ from: at(i), to: at(i + 1), walk: i < 5, drive: true }));
    const out = await mk(f).pairs(chain);
    expect(out).toHaveLength(25);
    expect(out[0]).toEqual({ walkSec: 60, walkM: 500, driveSec: 60, driveM: 500 });
    expect(out[10]!.walkSec).toBe(Infinity); // walking not asked
    expect(out[10]!.driveSec).toBe(60);
    // 25 chain legs: 3 drive requests + 1 walk request, far fewer than the 26x26 grid
    expect(f.mock.calls.length).toBeLessThanOrEqual(5);
    for (const [url] of f.mock.calls as unknown as [string][]) {
      const b = bodyOf(url);
      expect(b.sources.length * b.targets.length).toBeLessThanOrEqual(100);
    }
  });
  it('does not request pairs beyond the distance caps', async () => {
    const f = vi.fn(async () => json({ sources_to_targets: [[{ time: 1, distance: 1 }]] }));
    const far = { from: { id: 'a', lat: 40, lng: 10 }, to: { id: 'b', lat: 45, lng: 20 }, walk: true, drive: true };
    const out = await mk(f).pairs([far]);
    expect(f).not.toHaveBeenCalled();
    expect(out[0]!.driveSec).toBe(Infinity);
  });
});
