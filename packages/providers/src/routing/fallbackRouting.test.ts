import { describe, expect, it, vi } from 'vitest';
import { ProviderError } from '../core';
import { FallbackRouting } from './fallbackRouting';
import type { RoutingNode, RoutingProvider } from './types';

const nodes: RoutingNode[] = [{ id: 'a', lat: 1, lng: 1 }];
const tm = (tag: number) => ({ ids: ['a'], walkSec: [[tag]], driveSec: [[tag]], walkM: [[tag]], driveM: [[tag]] });
const rr = (tag: number) => ({ durationSec: tag, distanceM: tag, geometry: [], legs: [] });

function fake(tag: number, name: string) {
  const state = { fail: false, calls: 0 };
  const p: RoutingProvider & { name: string } = {
    name,
    async matrix() {
      state.calls++;
      if (state.fail) throw new ProviderError(502, 'upstream_error', 'down');
      return tm(tag);
    },
    async route() {
      state.calls++;
      if (state.fail) throw new TypeError('network');
      return rr(tag);
    },
  };
  return { p, state };
}

describe('FallbackRouting', () => {
  it('uses the first provider while healthy', async () => {
    const a = fake(1, 'osrm');
    const b = fake(2, 'valhalla');
    const f = new FallbackRouting([a.p, b.p]);
    expect((await f.matrix(nodes)).walkSec[0]![0]).toBe(1);
    expect(f.activeName).toBe('osrm');
    expect(b.state.calls).toBe(0);
  });

  it('fails over, stays sticky, retries after the cooldown, and reports switches', async () => {
    let t = 0;
    const a = fake(1, 'osrm');
    const b = fake(2, 'valhalla');
    const onSwitch = vi.fn();
    const f = new FallbackRouting([a.p, b.p], { now: () => t, onSwitch });
    a.state.fail = true;
    expect((await f.matrix(nodes)).walkSec[0]![0]).toBe(2);
    expect(f.activeName).toBe('valhalla');
    expect(onSwitch).toHaveBeenLastCalledWith('valhalla', undefined);
    expect(a.state.calls).toBe(1);
    // a recovers but is still cooling down and b is sticky
    a.state.fail = false;
    t = 4 * 60_000;
    await f.route('walk', [[1, 1], [2, 2]]);
    expect(a.state.calls).toBe(1);
    // b fails after the cooldown of a is over: a is healthy again
    b.state.fail = true;
    t = 5 * 60_000 + 1;
    expect((await f.matrix(nodes)).walkSec[0]![0]).toBe(1);
    expect(f.activeName).toBe('osrm');
    expect(onSwitch).toHaveBeenLastCalledWith('osrm', 'valhalla');
    // b is now cooling down and a is sticky
    await f.matrix(nodes);
    expect(b.state.calls).toBe(3);
  });

  it('keeps the last good provider first even when an earlier one becomes healthy', async () => {
    let t = 0;
    const a = fake(1, 'osrm');
    const b = fake(2, 'valhalla');
    const f = new FallbackRouting([a.p, b.p], { now: () => t });
    a.state.fail = true;
    await f.matrix(nodes);
    a.state.fail = false;
    t = 10 * 60_000;
    expect((await f.matrix(nodes)).walkSec[0]![0]).toBe(2);
    expect(a.state.calls).toBe(1);
  });

  it('throws the last error when all fail and probes the earliest-recovering provider afterwards', async () => {
    let t = 0;
    const a = fake(1, 'osrm');
    const b = fake(2, 'valhalla');
    const f = new FallbackRouting([a.p, b.p], { now: () => t });
    a.state.fail = b.state.fail = true;
    await expect(f.matrix(nodes)).rejects.toMatchObject({ code: 'upstream_error' });
    expect([a.state.calls, b.state.calls]).toEqual([1, 1]);
    t = 1000;
    await expect(f.route('walk', [[1, 1], [2, 2]])).rejects.toBeInstanceOf(TypeError);
    // all cooling down: exactly one probe (a failed first, so it recovers first)
    expect([a.state.calls, b.state.calls]).toEqual([2, 1]);
  });

  it('does not penalise a provider for a bad_request', async () => {
    const a = fake(1, 'osrm');
    const b = fake(2, 'valhalla');
    a.p.matrix = async () => {
      throw new ProviderError(400, 'bad_request', 'nodes');
    };
    const f = new FallbackRouting([a.p, b.p]);
    await expect(f.matrix(nodes)).rejects.toMatchObject({ status: 400 });
    expect(b.state.calls).toBe(0);
    expect(f.activeName).toBe('osrm');
  });

  it('names fall back to options or position', () => {
    const f = new FallbackRouting([{ matrix: async () => tm(1), route: async () => rr(1) }], { names: ['x'] });
    expect(f.activeName).toBe('x');
    expect(new FallbackRouting([fake(1, 'v').p]).activeName).toBe('v');
  });
});

describe('FallbackRouting.pairs', () => {
  const q = [{ from: { id: 'a', lat: 1, lng: 1 }, to: { id: 'b', lat: 1.01, lng: 1 }, walk: true, drive: true }];
  it('falls over to the next provider and emulates pairs through matrix when a provider has none', async () => {
    const a = fake(1, 'osrm');
    a.state.fail = true;
    a.p.pairs = async () => {
      throw new ProviderError(502, 'upstream_error', 'down');
    };
    const matrixOnly: RoutingProvider & { name: string } = {
      name: 'ors',
      async matrix(ns) {
        return { ids: ns.map((n) => n.id), walkSec: [[0, 70], [70, 0]], driveSec: [[0, 20], [20, 0]], walkM: [[0, 90], [90, 0]], driveM: [[0, 95], [95, 0]] };
      },
      async route() {
        return rr(1);
      },
    };
    const f = new FallbackRouting([a.p, matrixOnly], { cooldownMs: 1000 });
    const out = await f.pairs(q);
    expect(out).toEqual([{ walkSec: 70, walkM: 90, driveSec: 20, driveM: 95 }]);
  });
});
