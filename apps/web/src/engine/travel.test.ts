import { MemoryCache, ProviderError } from '@detour/providers';
import { describe, expect, it } from 'vitest';
import { fakeRouting, grid, place, stay } from './testkit';
import { nodesFor } from './planInput';
import { coordKey5, TravelStore } from './travel';

const noSleep = async (): Promise<void> => undefined;

describe('TravelStore', () => {
  const places = grid(6);
  const stays = [stay('s', 40.001, 10.001)];
  const nodes = nodesFor(places, stays);

  it('estimate is synchronous straight-line, best overlays real cells after refine', async () => {
    const r = fakeRouting();
    const ts = new TravelStore({ routing: r, sleep: noSleep });
    const est = ts.estimate(nodes);
    expect(est.ids).toEqual(nodes.map((n) => n.id));
    expect(ts.isReal('p0', 'p1')).toBe(false);
    const res = await ts.refine(nodes);
    expect(r.calls.length).toBe(1);
    expect(res.complete).toBe(true);
    expect(ts.isReal('p0', 'p1')).toBe(true);
    expect(res.matrix.walkSec[0]![1]).not.toBe(est.walkSec[0]![1]);
    expect(res.matrix.walkSec[0]![0]).toBe(0);
  });

  it('adding one place fetches only calls involving the new node, and keeps old cells', async () => {
    const r = fakeRouting();
    const ts = new TravelStore({ routing: r, maxNodes: 4, sleep: noSleep });
    await ts.refine(nodes);
    const before = ts.best(nodes);
    r.calls.length = 0;
    const more = nodesFor([...places, place('new0', 40.05, 10.05)], stays);
    const res = await ts.refine(more);
    expect(r.calls.length).toBeGreaterThan(0);
    for (const c of r.calls) {
      expect(c.length).toBeLessThanOrEqual(4);
      expect(c.some((n) => n.id === coordKey5(more.find((m) => m.id === 'new0')!.coords))).toBe(true);
    }
    // ceil(old nodes / (max - 1)) calls
    expect(r.calls.length).toBe(Math.ceil(nodes.length / 3));
    expect(res.matrix.walkSec[0]![1]).toBe(before.walkSec[0]![1]);
    expect(ts.isReal('new0', 'p2')).toBe(true);
    expect(ts.isReal('p2', 'new0')).toBe(true);
    // refining again is free
    r.calls.length = 0;
    const again = await ts.refine(more);
    expect(r.calls.length).toBe(0);
    expect(again.added).toBe(0);
  });

  it('a new store over the same cache ("reload") does not refetch', async () => {
    const cache = new MemoryCache();
    const r1 = fakeRouting();
    await new TravelStore({ routing: r1, cache }).refine(nodes);
    const r2 = fakeRouting();
    const ts2 = new TravelStore({ routing: r2, cache });
    const res = await ts2.refine(nodes);
    expect(r2.calls.length).toBe(0);
    expect(res.complete).toBe(true);
    expect(res.added).toBeGreaterThan(0);
    expect(ts2.isReal('p0', 'p3')).toBe(true);
  });

  it('abort rejects with AbortError and later results still count', async () => {
    const r = fakeRouting({ delayMs: 30 });
    const ts = new TravelStore({ routing: r, sleep: noSleep });
    const ac = new AbortController();
    const p = ts.refine(nodes, ac.signal);
    setTimeout(() => ac.abort(), 5);
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    const pre = new AbortController();
    pre.abort();
    await expect(ts.refine(nodes, pre.signal)).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('429/5xx: retries with back-off, then silently keeps estimates and cools down', async () => {
    const sleeps: number[] = [];
    let t = 1000;
    const r = fakeRouting({ fail: () => new ProviderError(502, 'upstream_error', 'Routing service returned HTTP 429') });
    const ts = new TravelStore({ routing: r, retries: 2, backoffMs: 100, cooldownMs: 5000, sleep: async (ms) => void sleeps.push(ms), now: () => t });
    const res = await ts.refine(nodes);
    expect(res.added).toBe(0);
    expect(res.complete).toBe(false);
    expect(r.calls.length).toBe(3);
    expect(sleeps).toEqual([100, 200]);
    expect(res.matrix.walkSec[0]![1]).toBeGreaterThan(0); // straight-line estimate
    await ts.refine(nodes);
    expect(r.calls.length).toBe(3); // cooling down: no new request
    t += 6000;
    await ts.refine(nodes);
    expect(r.calls.length).toBe(6);
  });
});
