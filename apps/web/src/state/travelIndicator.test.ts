import { MemoryCache } from '@detour/providers';
import type { PairQuery } from '@detour/providers';
import { haversineM, type Place } from '@detour/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTripEngine } from '../engine';
import { fakeRouting, grid } from '../engine/testkit';
import { setEngine } from './engine';
import { useStore } from './store';
import { resetTripRuntime } from './tripSlice';

const stats = { total: 0, withCoords: 0, recoveredFromUrl: 0, unresolved: 0, duplicatesRemoved: 0, missingCountry: 0, skipped: 0 };
const places = (n: number): Place[] => grid(n).map((p) => ({ ...p, countryCode: 'AA', city: 'Testville' }));
const S = () => useStore.getState();
const flush = (ms = 20) => new Promise((r) => setTimeout(r, ms));

/** Router that can time listed pairs; `gate` holds back answers so the in-between state can be observed. */
function pairRouter() {
  const base = fakeRouting();
  const asked: PairQuery[][] = [];
  let release: (() => void) | null = null;
  const gate: { wait: Promise<void> | null } = { wait: null };
  return {
    asked,
    hold: () => {
      gate.wait = new Promise<void>((r) => (release = r));
    },
    release: () => release?.(),
    router: {
      ...base,
      async pairs(qs: PairQuery[]) {
        asked.push(qs);
        if (gate.wait) await gate.wait;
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
    },
  };
}

let pr: ReturnType<typeof pairRouter>;
beforeEach(() => {
  pr = pairRouter();
  setEngine(
    createTripEngine({
      routing: pr.router,
      weather: { days: async () => [] },
      fx: { rates: async (b: string) => ({ base: b, rates: {} as Record<string, number> }) },
      cache: new MemoryCache(),
    }),
  );
  useStore.getState().startOver();
});
afterEach(() => {
  resetTripRuntime();
  setEngine(null);
  vi.unstubAllGlobals();
});

describe('travel indicator with a router that times listed pairs', () => {
  it('is estimated, then real only when every leg shown is real; far fewer pairs than N squared', async () => {
    S().loadImport(places(16), [], stats);
    S().toggleCountry('AA');
    pr.hold();
    S().setStep('setup');
    expect(S().travelReal).toBe(false);
    expect(S().travelPartial).toBe(false);
    pr.release();
    await flush(80);
    expect(S().travelReal).toBe(true);
    expect(S().travelPartial).toBe(false);
    const pairs = pr.asked.reduce((n, q) => n + q.length, 0);
    expect(pairs).toBeLessThan(17 * 17);
    // a manual move can create a leg that was never timed; once timed the plan is real again
    pr.hold();
    S().movePlaceTo(S().assignments[0]!.placeIds[0]!, 2);
    pr.release();
    await flush(80);
    expect(S().travelReal).toBe(true);
  });
});
