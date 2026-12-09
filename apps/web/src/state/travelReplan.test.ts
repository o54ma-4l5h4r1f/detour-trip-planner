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
import { noteInteraction, resetInteraction } from './interaction';

const stats = { total: 0, withCoords: 0, recoveredFromUrl: 0, unresolved: 0, duplicatesRemoved: 0, missingCountry: 0, skipped: 0 };
const S = () => useStore.getState();
const flush = (ms = 60) => new Promise((r) => setTimeout(r, ms));
let SLOW = 1.6;
/** Seconds added to every real leg on top of SLOW (many small shifts instead of one big one). */
let ADD = 0;

/** Places ~2-3 km apart so that real road times (1.6x the straight-line estimates) matter. */
const spread = (n: number, step = 1): Place[] =>
  Array.from({ length: n }, (_, i) => place(`p${i}`, 40 + (i % 4) * 0.02 * step, 10 + Math.floor(i / 4) * 0.025 * step, { countryCode: 'AA', city: 'Testville' }));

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
            walkSec: q.walk ? Math.round(e.walkSec * SLOW) + ADD : Infinity,
            walkM: q.walk ? Math.round(e.m * SLOW) : Infinity,
            driveSec: q.drive ? Math.round(e.driveSec * SLOW) + ADD : Infinity,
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
  SLOW = 1.6;
  ADD = 0;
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

function openOn(step: 'setup' | 'plan', n = 16, hours = 7, tight = 1) {
  S().loadImport(spread(n, tight), [], stats);
  S().toggleCountry('AA');
  sr.hold();
  S().setStep('setup');
  S().setBackBy(S().settings.leaveTime + Math.round(hours * 60));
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

  it('while the user is acting on a plan control, real road times only re-time: the order is kept, the re-plan waits until it is quiet', async () => {
    const order = (): string => JSON.stringify(S().assignments.map((a) => a.placeIds));
    openOn('plan');
    const before = order();
    // a plan control has focus and was just used
    vi.stubGlobal('document', { activeElement: { closest: (sel: string) => (sel.includes('#panel') ? {} : null) }, body: {}, addEventListener: () => undefined });
    noteInteraction();
    sr.release();
    await flush(250);
    expect(S().travelReal).toBe(true);
    expect(order()).toBe(before); // nothing reordered under the user's hands
    expect(S().announce).not.toBe('Plan updated with real road times');
    // quiet again: the deferred re-plan runs once and leaves no automatic day late
    resetInteraction();
    await flush(2400);
    expect(lateDays()).toEqual([]);
    expect(order()).not.toBe(before);
    expect(S().announce).toBe('Plan updated with real road times');
  });

  it('many small shifts (+59 s on every leg, none above a minute) still leave no late unlocked day', async () => {
    SLOW = 1;
    ADD = 59;
    // many short visits (15 min each): a day has more than fifteen legs, so the small shifts add up past the planner's 15-minute slack
    S().loadImport(spread(60, 0.3).map((p) => ({ ...p, category: 'transport' as const })), [], stats);
    S().toggleCountry('AA');
    sr.hold();
    S().setStep('plan');
    S().setMealBreaks(false);
    S().setPace('packed');
    // the latest return time at which some day has no slack on the estimates: the accumulated shifts, not any single leg, make it late
    let best = { b: 0, slack: Infinity };
    for (let b = 910; b >= 880 && best.slack > 0; b--) {
      S().setBackBy(b);
      const slack = b - Math.max(...S().plan!.days.map((d) => d.back));
      if (slack < best.slack) best = { b, slack };
    }
    S().setBackBy(best.b);
    expect(best.slack).toBeLessThan(2);
    expect(lateDays()).toEqual([]);
    const before = replans;
    sr.release();
    await flush(300);
    expect(S().travelReal).toBe(true);
    expect(S().manualEdits).toBe(false);
    expect(replans).toBeGreaterThan(before);
    expect(lateDays()).toEqual([]);
  });

  it('the dismissed note marker lives in the store and is reset by start over / a new import', () => {
    useStore.setState({ travelNote: 2 });
    S().dismissTravelNote();
    expect(S().travelNoteSeen).toBe(2);
    S().startOver();
    expect(S().travelNote).toBe(0);
    expect(S().travelNoteSeen).toBe(0);
    useStore.setState({ travelNote: 1 }); // the first note of the new trip is not suppressed by the old dismissal
    expect(S().travelNote).toBeGreaterThan(S().travelNoteSeen);
    S().dismissTravelNote();
    S().loadImport(spread(4), [], stats);
    expect(S().travelNoteSeen).toBe(0);
  });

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
