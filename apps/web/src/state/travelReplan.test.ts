import { MemoryCache } from '@detour/providers';
import type { PairQuery } from '@detour/providers';
import { straightLineLeg } from '@detour/planner';
import type { Place } from '@detour/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTripEngine } from '../engine';
import { fakeRouting, place } from '../engine/testkit';
import * as engineMod from './engine';
import { useStore } from './store';
import { resetTripRuntime } from './tripSlice';

const stats = { total: 0, withCoords: 0, recoveredFromUrl: 0, unresolved: 0, duplicatesRemoved: 0, missingCountry: 0, skipped: 0 };
const S = () => useStore.getState();
const flush = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const SLOW = 1.6;

/** Places ~2-3 km apart so that real road times (1.6x the straight-line estimates) matter. */
const spread = (n: number): Place[] =>
  Array.from({ length: n }, (_, i) => place(`p${i}`, 40 + (i % 4) * 0.02, 10 + Math.floor(i / 4) * 0.025, { countryCode: 'AA', city: 'Testville' }));

function slowRouter() {
  const base = fakeRouting();
  let release: (() => void) | null = null;
  const gate: { wait: Promise<void> | null } = { wait: null };
  return {
    hold: () => {
      gate.wait = new Promise<void>((r) => (release = r));
    },
    release: () => release?.(),
    router: {
      ...base,
      async pairs(qs: PairQuery[]) {
        if (gate.wait) await gate.wait;
        return qs.map((q) => {
          const e = straightLineLeg({ lat: q.from.lat, lng: q.from.lng }, { lat: q.to.lat, lng: q.to.lng });
          return {
            walkSec: q.walk ? Math.round(e.walkSec * SLOW) : Infinity,
            walkM: q.walk ? Math.round(e.m * SLOW) : Infinity,
            driveSec: q.drive ? Math.round(e.driveSec * SLOW) : Infinity,
            driveM: q.drive ? Math.round(e.m * SLOW) : Infinity,
          };
        });
      },
    },
  };
}

let sr: ReturnType<typeof slowRouter>;
let replans = 0;
beforeEach(() => {
  sr = slowRouter();
  const eng = createTripEngine({
    routing: sr.router,
    weather: { days: async () => [] },
    fx: { rates: async (b: string) => ({ base: b, rates: {} as Record<string, number> }) },
    cache: new MemoryCache(),
  });
  replans = 0;
  const orig = eng.replan;
  eng.replan = (s) => (replans++, orig(s));
  engineMod.setEngine(eng);
  useStore.getState().startOver();
});
afterEach(() => {
  resetTripRuntime();
  engineMod.setEngine(null);
  vi.unstubAllGlobals();
});

const lateDays = (): number[] => S().plan!.days.flatMap((d, i) => (d.lateMin > 0 && !d.locked ? [i] : []));

function openOn(step: 'setup' | 'plan') {
  S().loadImport(spread(16), [], stats);
  S().toggleCountry('AA');
  sr.hold();
  S().setStep('setup');
  S().setBackBy(S().settings.leaveTime + 7 * 60);
  if (step === 'plan') S().setStep('plan');
}

describe('real road times re-plan unedited days (never leave an automatic day late)', () => {
  for (const step of ['setup', 'plan'] as const) {
    it(`no manual edits, on ${step}: no late unlocked day after refinement, at most 2 re-plans, announced`, async () => {
      openOn(step);
      const note = S().travelNote;
      const before = replans;
      sr.release();
      await flush(200);
      expect(S().travelReal).toBe(true);
      expect(lateDays()).toEqual([]);
      expect(replans - before).toBeLessThanOrEqual(2);
      if (step === 'plan') expect(S().travelNote).toBeGreaterThan(note); // re-planned off the Setup step
      expect(S().manualEdits).toBe(false);
      if (S().travelNote > note) expect(S().announce).toBe('Plan updated with real road times');
    });
  }

  it('manual edit: order stays identical, the late flag shows', async () => {
    openOn('plan');
    // a manual move on estimates; then real times arrive
    S().movePlaceTo(S().assignments[0]!.placeIds[0]!, 1);
    expect(S().manualEdits).toBe(true);
    const order = JSON.stringify([S().assignments.map((a) => a.placeIds), S().leftover]);
    const before = replans;
    sr.release();
    await flush(200);
    expect(JSON.stringify([S().assignments.map((a) => a.placeIds), S().leftover])).toBe(order);
    expect(replans).toBe(before);
    expect(S().travelNote).toBe(0);
    expect(S().plan!.days.some((d) => d.lateMin > 0)).toBe(true); // flagged, not hidden
  });

  it('a locked day is kept verbatim and may be late (flagged)', async () => {
    openOn('plan');
    S().toggleLock(0);
    const locked = [...S().assignments[0]!.placeIds];
    sr.release();
    await flush(200);
    expect(S().assignments[0]!.placeIds).toEqual(locked);
    expect(S().assignments[0]!.locked).toBe(true);
    expect(lateDays()).toEqual([]); // unlocked days are never late
  });

  it('held Discover additions stay in Later through a refinement re-plan', async () => {
    openOn('plan');
    S().addDiscovered(place('disc', 40.01, 10.01, { source: 'discover', countryCode: 'AA' }));
    expect(S().leftover).toContain('disc');
    sr.release();
    await flush(200);
    expect(S().leftover).toContain('disc');
  });
});
