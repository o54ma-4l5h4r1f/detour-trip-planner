import { haversineM } from '@detour/shared';
import type { PairQuery, PairResult, RoutingProvider } from '@detour/providers';
import { describe, expect, it } from 'vitest';
import { plan } from '@detour/planner';
import { buildPlanInput, nodesFor } from './planInput';
import { legsOfPlan, TravelStore } from './travel';
import { place, settings, stay } from './testkit';

const noSleep = async (): Promise<void> => undefined;

/** Fake router that only knows `pairs` and counts what it was asked. */
function pairRouting(): RoutingProvider & { calls: PairQuery[][]; asked: number; walkAsked: number } {
  const f = {
    calls: [] as PairQuery[][],
    asked: 0,
    walkAsked: 0,
    async matrix(): Promise<never> {
      throw new Error('full matrix must not be used');
    },
    async route(): Promise<never> {
      throw new Error('n/a');
    },
    async pairs(qs: PairQuery[]): Promise<PairResult[]> {
      f.calls.push(qs);
      f.asked += qs.length;
      f.walkAsked += qs.filter((q) => q.walk).length;
      return qs.map((q) => {
        const d = haversineM(q.from, q.to);
        return {
          walkSec: q.walk ? Math.round(d / 1.1) : Infinity,
          walkM: q.walk ? Math.round(d * 1.2) : Infinity,
          driveSec: q.drive ? Math.round(d / 8) + 60 : Infinity,
          driveM: q.drive ? Math.round(d * 1.25) : Infinity,
        };
      });
    },
  };
  return f;
}

/** 40 places across ~200 km, two stays. */
const wide = Array.from({ length: 40 }, (_, i) => place(`w${i}`, 40 + (i % 8) * 0.25 + (i % 3) * 0.01, 10 + Math.floor(i / 8) * 0.4));
const stays = [stay('a', 40.02, 10.02), stay('b', 41.0, 11.0, 2)];

describe('proportional travel refinement', () => {
  const nodes = nodesFor(wide, stays);
  const st = settings({ days: 4, backBy: 1300 });
  const makePlan = (ts: TravelStore) => plan(buildPlanInput({ places: wide, stays, settings: st, travel: ts.best(nodes) }));

  it('first requests cover every leg of the plan in a few calls; total pairs are far below N squared', async () => {
    const r = pairRouting();
    const ts = new TravelStore({ routing: r, sleep: noSleep });
    const p = makePlan(ts);
    expect(ts.legsState(legsOfPlan(p))).toBe('estimated');
    let current = p;
    let firstCalls = -1;
    await ts.refinePlan(nodes, {
      legs: () => legsOfPlan(current),
      walkLimitMin: st.walkLimitMin,
      onBatch: (stage) => {
        if (firstCalls < 0 && stage === 'plan') {
          firstCalls = r.calls.length;
          expect(ts.legsState(legsOfPlan(current))).toBe('real');
        }
        current = makePlan(ts);
      },
    });
    expect(firstCalls).toBeGreaterThan(0);
    expect(firstCalls).toBeLessThanOrEqual(3);
    const N = nodes.length;
    expect(r.asked).toBeLessThan((N * N) / 2);
    expect(r.calls.every((c) => c.length <= 60)).toBe(true);
    // finally the plan on screen is real
    expect(ts.legsState(legsOfPlan(current))).toBe('real');
  });

  it('never asks for a walk that could not fit the limit, nor drives beyond the router cap', async () => {
    const r = pairRouting();
    const ts = new TravelStore({ routing: r, sleep: noSleep });
    await ts.refinePlan(nodes, { legs: () => [], walkLimitMin: 20 });
    const maxWalkKm = (20 / 60) * 6;
    for (const q of r.calls.flat()) {
      const km = haversineM(q.from, q.to) / 1000;
      if (q.walk) expect(km).toBeLessThanOrEqual(maxWalkKm + 1e-9);
      if (q.drive) expect(km).toBeLessThanOrEqual(145);
    }
    // far apart pairs keep their estimate and are not real
    expect(ts.isReal('w0', 'w39')).toBe(false);
  });

  it('asks each pair/mode once per session', async () => {
    const r = pairRouting();
    const ts = new TravelStore({ routing: r, sleep: noSleep });
    await ts.refinePlan(nodes, { legs: () => [], walkLimitMin: 20 });
    const n = r.asked;
    await ts.refinePlan(nodes, { legs: () => [], walkLimitMin: 20 });
    expect(r.asked).toBe(n);
  });

  it('indicator: estimated, partly estimated, real', async () => {
    const r = pairRouting();
    const ts = new TravelStore({ routing: r, sleep: noSleep });
    const three = nodesFor([wide[0]!, wide[1]!, wide[2]!], [stays[0]!]);
    const legs = [
      { fromId: 'w0', toId: 'w1', mode: 'drive' as const },
      { fromId: 'w1', toId: 'w2', mode: 'drive' as const },
    ];
    ts.estimate(three);
    expect(ts.legsState(legs)).toBe('estimated');
    await ts.refinePlan(three, { legs: () => legs.slice(0, 1), walkLimitMin: 20, k: 0 });
    expect(ts.legsState(legs)).toBe('partial');
    await ts.refinePlan(three, { legs: () => legs, walkLimitMin: 20, k: 0 });
    expect(ts.legsState(legs)).toBe('real');
    expect(ts.legsState([])).toBe('estimated');
  });
});
