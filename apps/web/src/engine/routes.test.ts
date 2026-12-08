import { MemoryCache } from '@detour/providers';
import { describe, expect, it } from 'vitest';
import { curve, fallbackGeometry, RouteGeometryStore, simplify } from './routes';
import { fakeRouting } from './testkit';

const A = { lat: 40, lng: 10 };
const B = { lat: 40.01, lng: 10.01 };

describe('route geometry', () => {
  it('falls back to straight (walk) or curve (drive) until real data arrives', async () => {
    const r = fakeRouting();
    const s = new RouteGeometryStore({ routing: r });
    expect(s.peek('walk', A, B)).toEqual({ points: [[40, 10], [40.01, 10.01]], real: false });
    const d = s.peek('drive', A, B);
    expect(d.real).toBe(false);
    expect(d.points.length).toBe(25);
    expect(d.points[0]).toEqual([40, 10]);
    const last = d.points[24]!;
    expect(last[0]).toBeCloseTo(40.01, 9);
    const g = await s.load('drive', A, B);
    expect(g.real).toBe(true);
    expect(s.peek('drive', A, B).real).toBe(true);
    expect(fallbackGeometry('drive', A, B)).toEqual(curve(A, B));
  });

  it('dedupes in-flight requests and caches (memory + session cache)', async () => {
    const r = fakeRouting();
    const cache = new MemoryCache();
    const s = new RouteGeometryStore({ routing: r, cache });
    await Promise.all([s.load('walk', A, B), s.load('walk', A, B), s.load('walk', A, B)]);
    expect(r.routeCalls).toBe(1);
    const s2 = new RouteGeometryStore({ routing: r, cache });
    const g = await s2.load('walk', A, B);
    expect(g.real).toBe(true);
    expect(r.routeCalls).toBe(1);
  });

  it('limits concurrency to 2', async () => {
    let running = 0;
    let peak = 0;
    const r = fakeRouting();
    const orig = r.route.bind(r);
    r.route = async (m, p) => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((x) => setTimeout(x, 10));
      running--;
      return orig(m, p);
    };
    const s = new RouteGeometryStore({ routing: r });
    await s.loadAll(Array.from({ length: 6 }, (_, i) => ({ mode: 'walk' as const, from: A, to: { lat: 40.01 + i * 0.001, lng: 10 } })));
    expect(peak).toBe(2);
    expect(r.routeCalls).toBe(6);
  });

  it('failure resolves to the placeholder and is not retried immediately', async () => {
    let t = 0;
    const r = fakeRouting();
    r.route = async () => {
      r.routeCalls++;
      throw new Error('boom');
    };
    const s = new RouteGeometryStore({ routing: r, now: () => t, retryAfterMs: 1000 });
    expect((await s.load('walk', A, B)).real).toBe(false);
    await s.load('walk', A, B);
    expect(r.routeCalls).toBe(1);
    t = 2000;
    await s.load('walk', A, B);
    expect(r.routeCalls).toBe(2);
  });

  it('simplify rounds to 5 decimals, drops collinear points and keeps endpoints', () => {
    const pts = simplify([[1.000001, 1], [1.000002, 1.1], [1.0000031, 1.2], [1.1, 1.3]]);
    expect(pts[0]).toEqual([1, 1]);
    expect(pts[pts.length - 1]).toEqual([1.1, 1.3]);
    expect(pts.length).toBe(3);
  });
});
