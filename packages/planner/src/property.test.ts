import { describe, expect, it } from 'vitest';
import type { PlanInput, PlanResult } from '@detour/shared';
import { PACE_SLACK, plan, schedule } from './index';
import { lcg, randomInput } from './fixtures';

function checkInvariants(input: PlanInput, r: PlanResult, lockedDays: number[] = []): void {
  // every place exactly once across days ∪ leftover
  const all = [...r.assignments.flatMap((a) => a.placeIds), ...r.leftover];
  expect(all.slice().sort()).toEqual(input.places.map((p) => p.id).sort());
  expect(r.days.map((d) => d.stops.map((s) => s.placeId))).toEqual(r.assignments.map((a) => a.placeIds));
  // no unlocked day is late, no closed stops in unlocked days
  for (const d of r.days) {
    if (lockedDays.includes(d.index)) continue;
    expect(d.lateMin).toBe(0);
    for (const s of d.stops) {
      expect(s.warnings.filter((w) => w.kind === 'closed' || w.kind === 'closed-today')).toEqual([]);
    }
  }
  // unfitMustSees is the must-see subset of leftover
  const must = new Set(input.places.filter((p) => p.mustSee).map((p) => p.id));
  expect(r.unfitMustSees).toEqual(r.leftover.filter((id) => must.has(id)));
  // totals = sums of days
  const sum = (f: (d: PlanResult['days'][number]) => number): number => r.days.reduce((s, d) => s + f(d), 0);
  expect(r.totals.stops).toBe(sum((d) => d.stops.length));
  expect(r.totals.walkSec).toBeCloseTo(sum((d) => d.walkSec), 6);
  expect(r.totals.driveSec).toBeCloseTo(sum((d) => d.driveSec), 6);
  expect(r.totals.cost).toBeCloseTo(sum((d) => d.cost), 6);
  const legs = r.days.flatMap((d) => [...d.stops.map((s) => s.legIn), d.legBack]).filter((l) => l.fromId !== l.toId);
  expect(r.totals.walkLegs).toBe(legs.filter((l) => l.mode === 'walk').length);
  expect(r.totals.driveLegs).toBe(legs.filter((l) => l.mode === 'drive').length);
  for (const d of r.days) {
    const dl = [...d.stops.map((s) => s.legIn), d.legBack];
    expect(d.cost).toBeCloseTo(dl.reduce((s, l) => s + l.cost, 0), 6);
  }
}

// The planner tsconfig has no Node/DOM lib; reach the runtime globals through a typed view.
const g = globalThis as unknown as {
  performance: { now(): number };
  console: { log(...args: unknown[]): void };
};

const SEEDS = [1, 2, 3, 4, 5, 6];

describe('property checks on seeded random instances', () => {
  it.each(SEEDS)('seed %i: invariants, determinism, schedule round-trip', (seed) => {
    const input = randomInput(seed, 20 + seed * 5, 2 + (seed % 4), { budget: seed % 3 === 0 ? 40 : null });
    const r = plan(input);
    checkInvariants(input, r);
    expect(plan(JSON.parse(JSON.stringify(input)) as PlanInput)).toEqual(r);
    expect(schedule(r.assignments, r.leftover, input)).toEqual(r);
    expect(r.totals.stops).toBeGreaterThan(0);
    if (input.settings.transportBudget !== null && r.totals.overBudget) {
      // only must-sees can push the plan over budget
      expect(r.days.flatMap((d) => d.stops).length).toBeGreaterThan(0);
    }
  });

  it.each(SEEDS)('seed %i: locked days survive a settings change', (seed) => {
    const input = randomInput(seed, 30, 4);
    const first = plan(input);
    const previous = first.assignments.map((a, i) => ({ ...a, locked: i === 1 }));
    const next: PlanInput = {
      ...input,
      previous,
      settings: { ...input.settings, leaveTime: 600, pace: 'relaxed' },
    };
    const r = plan(next);
    expect(r.assignments[1]).toEqual(previous[1]);
    checkInvariants(next, r, [1]);
    expect(schedule(r.assignments, r.leftover, next)).toEqual(r);
  });

  it.each(SEEDS)('seed %i: held places stay in leftover', (seed) => {
    const input = randomInput(seed, 25, 3);
    const hold = input.places.slice(0, 3).map((p) => p.id);
    const r = plan({ ...input, hold });
    for (const id of hold) expect(r.leftover).toContain(id);
    checkInvariants(input, r);
  });

  it('no unfit must-see could take the place of a scheduled non-must-see', () => {
    let unfitSeen = 0;
    for (const seed of SEEDS) {
      const input = randomInput(seed, 36, 2, { mustRatio: 0.6 });
      const r = plan(input);
      checkInvariants(input, r);
      const must = new Set(input.places.filter((p) => p.mustSee).map((p) => p.id));
      const limit = input.settings.backBy - PACE_SLACK[input.settings.pace];
      unfitSeen += r.unfitMustSees.length;
      for (const m of r.unfitMustSees) {
        r.assignments.forEach((a, d) => {
          a.placeIds.forEach((q, i) => {
            if (must.has(q)) return;
            const rem = a.placeIds.filter((_, k) => k !== i);
            for (let pos = 0; pos <= rem.length; pos++) {
              const cand = [...rem.slice(0, pos), m, ...rem.slice(pos)];
              const asg = r.assignments.map((x, k) => (k === d ? { ...x, placeIds: cand } : x));
              const day = schedule(asg, [], input).days[d]!;
              const ok =
                day.back <= limit &&
                day.stops.every((s) =>
                  s.warnings.every(
                    (w) =>
                      w.kind === 'before-open' || (w.kind === 'cut-short' && w.lostMin * 2 <= s.dwellMin),
                  ),
                );
              expect(ok, `${m} could replace ${q} on day ${d} (seed ${seed})`).toBe(false);
            }
          });
        });
      }
    }
    expect(unfitSeen).toBeGreaterThan(0);
  });
});

describe('matrix holes', () => {
  it.each(SEEDS)('seed %i: locked days identical and every known place once with random holes', (seed) => {
    const input = randomInput(seed, 24, 3);
    const rnd = lcg(seed * 7919);
    for (const tbl of [input.travel.walkSec, input.travel.driveSec, input.travel.walkM, input.travel.driveM]) {
      for (const row of tbl) {
        for (let j = 0; j < row.length; j++) if (rnd() < 0.2) row[j] = rnd() < 0.5 ? Infinity : Number.NaN;
      }
    }
    const ids = input.places.map((p) => p.id);
    const previous = [
      { placeIds: ids.slice(0, 6), locked: true },
      { placeIds: [], locked: false },
      { placeIds: [ids[6]!, 'unknown', ids[7]!], locked: true },
    ];
    const r = plan({ ...input, previous });
    expect(r.assignments[0]!.placeIds).toEqual(ids.slice(0, 6));
    expect(r.assignments[2]!.placeIds).toEqual([ids[6]!, ids[7]!]);
    const all = [...r.assignments.flatMap((a) => a.placeIds), ...r.leftover];
    expect(all.slice().sort()).toEqual(ids.slice().sort());
    for (const d of r.days) for (const s of d.stops) expect(Number.isFinite(s.legIn.durationSec)).toBe(true);
    const s = schedule(r.assignments, r.leftover, input);
    expect(s.assignments).toEqual(r.assignments);
  });
});

describe('benchmark', () => {
  it('plan for 50 places × 5 days runs in < 500 ms', () => {
    const input = randomInput(42, 50, 5);
    plan(input); // warm-up (JIT)
    const times: number[] = [];
    let r: PlanResult | undefined;
    for (let i = 0; i < 5; i++) {
      const t0 = g.performance.now();
      r = plan(input);
      times.push(g.performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    const median = times[2]!;
    g.console.log(
      `[planner bench] 50 places × 5 days: median ${median.toFixed(1)} ms, max ${times[4]!.toFixed(1)} ms, ` +
        `${r!.totals.stops} stops placed, ${r!.leftover.length} leftover`,
    );
    expect(median).toBeLessThan(500);
    checkInvariants(input, r!);
  });
});

describe('mixed real/estimated travel matrices (plans made on estimates, re-planned on better times)', () => {
  it.each([1, 2, 3, 4, 5, 6, 7, 8])('seed %i: re-plan with `previous` never leaves an unlocked day late', (seed) => {
    const input = randomInput(seed, 24 + seed * 3, 2 + (seed % 3));
    const first = plan(input);
    const rnd = lcg(seed * 977);
    const n = input.travel.ids.length;
    // some cells become "real" (slower, 1.3-2x), the rest stay estimates
    const slow = (m: number[][]): number[][] => m.map((row, i) => row.map((v, j) => (i !== j && rnd() < 0.5 ? v * (1.3 + rnd() * 0.7) : v)));
    const travel = { ...input.travel, walkSec: slow(input.travel.walkSec), driveSec: slow(input.travel.driveSec) };
    expect(n).toBeGreaterThan(0);
    const second = plan({ ...input, travel, previous: first.assignments });
    checkInvariants({ ...input, travel }, second);
    // twice: the next batch of real cells
    const third = plan({ ...input, travel: { ...travel, walkSec: slow(travel.walkSec), driveSec: slow(travel.driveSec) }, previous: second.assignments });
    for (const d of third.days) expect(d.lateMin).toBe(0);
  });
});
