import { MemoryCache } from '@detour/providers';
import { describe, expect, it } from 'vitest';
import { createTripEngine } from './engine';
import type { TripState } from './engine';
import { buildPlanInput, nodesFor, toPlannerPlaces } from './planInput';
import { fakeRouting, grid, place, settings, stay } from './testkit';

const mkState = (over: Partial<TripState> = {}): TripState => ({
  places: grid(10),
  stays: [stay('s', 40.002, 10.002)],
  settings: settings({ days: 2 }),
  assignments: [],
  leftover: [],
  dwellOverrides: {},
  hold: [],
  ...over,
});

const deps = () => {
  const routing = fakeRouting();
  return {
    routing,
    weather: { days: async () => [] },
    fx: { rates: async (b: string) => ({ base: b, rates: {} as Record<string, number> }) },
    cache: new MemoryCache(),
  };
};
const ids = (r: { assignments: { placeIds: string[] }[] }): string[][] => r.assignments.map((d) => d.placeIds);

describe('planInput', () => {
  it('skips unresolved places and places used as a stay; fills visit minutes', () => {
    const ps = [
      place('a', 1, 1, { category: 'food' }),
      place('b', 1, 1, { coords: null }),
      place('h', 1, 1, { category: 'stay' }),
      place('c', 1, 1, { visitMinutes: 33 }),
    ];
    const out = toPlannerPlaces(ps, [{ ...stay('s', 1, 1), placeId: 'h' }]);
    expect(out.map((p) => [p.id, p.visitMinutes])).toEqual([['a', 60], ['c', 33]]);
    expect(nodesFor(ps, [{ ...stay('s', 1, 1), placeId: 'h' }]).map((n) => n.id)).toEqual(['a', 'c', 'stay:s']);
  });
  it('buildPlanInput omits empty optional fields', () => {
    const i = buildPlanInput({ places: [], stays: [], settings: settings(), travel: { ids: [], walkSec: [], driveSec: [], walkM: [], driveM: [] } });
    expect('previous' in i).toBe(false);
    expect('hold' in i).toBe(false);
  });
});

describe('engine', () => {
  it('replan is synchronous, covers every place once, and respects locks', () => {
    const eng = createTripEngine(deps());
    const s = mkState();
    const r = eng.replan(s);
    const all = [...r.assignments.flatMap((d) => d.placeIds), ...r.leftover].sort();
    expect(all).toEqual(s.places.map((p) => p.id).sort());
    expect(r.days.length).toBe(2);

    const locked = { ...s, assignments: [{ placeIds: ['p9', 'p8'], locked: true }, { placeIds: [], locked: false }], leftover: [] };
    const r2 = eng.replan(locked);
    expect(r2.assignments[0]).toEqual({ placeIds: ['p9', 'p8'], locked: true });
    expect(r2.assignments[1]!.placeIds).not.toContain('p9');
  });

  it('replan then reschedule is consistent', () => {
    const eng = createTripEngine(deps());
    const s = mkState();
    const r = eng.replan(s);
    const r2 = eng.reschedule(s, r.assignments, r.leftover);
    expect(r2).toEqual(r);
    // a manual move changes the order but not the membership
    const moved = eng.movePlace(eng.arrangement(r), 'p0', 1);
    const r3 = eng.reschedule(s, moved.assignments, moved.leftover);
    expect(r3.assignments[1]!.placeIds).toContain('p0');
    expect(r3.days.length).toBe(2);
  });

  it('adding a place with hold keeps existing days identical and puts it in the leftover', () => {
    const eng = createTripEngine(deps());
    const s = mkState();
    const r = eng.replan(s);
    const added = place('new', 40.01, 10.01);
    const s2: TripState = { ...s, places: [...s.places, added], assignments: r.assignments, leftover: r.leftover, hold: ['new'] };
    const r2 = eng.replan(s2);
    expect(ids(r2)).toEqual(ids(r));
    expect(r2.days.map((d) => [d.leave, d.back])).toEqual(r.days.map((d) => [d.leave, d.back]));
    expect(r2.leftover).toContain('new');
    // once it is known and still held, a normal replan also keeps it out
    const r3 = eng.replan({ ...s2, assignments: r2.assignments, leftover: r2.leftover });
    expect(r3.leftover).toContain('new');
    // without hold it gets planned
    const r4 = eng.replan({ ...s2, hold: [] });
    expect(r4.leftover).not.toContain('new');
  });

  it('refineTravel upgrades the matrix, notifies once, then is silent', async () => {
    const d = deps();
    const eng = createTripEngine(d);
    const s = mkState();
    const est = eng.matrix(s);
    let n = 0;
    await new Promise<void>((resolve) => {
      eng.refineTravel(s, () => {
        n++;
        resolve();
      });
    });
    expect(n).toBe(1);
    expect(eng.matrix(s).walkSec[0]![1]).not.toBe(est.walkSec[0]![1]);
    await new Promise<void>((r) => {
      eng.refineTravel(s, () => n++);
      setTimeout(r, 20);
    });
    expect(n).toBe(1);
  });

  it('abort prevents the notification', async () => {
    const d = deps();
    d.routing.matrix = new Proxy(d.routing.matrix, {}) as typeof d.routing.matrix;
    const eng = createTripEngine(d);
    let n = 0;
    const abort = eng.refineTravel(mkState(), () => n++);
    abort();
    await new Promise((r) => setTimeout(r, 20));
    expect(n).toBe(0);
  });

  it('tidy returns a valid result and resolveTaxi falls back to static rates', async () => {
    const eng = createTripEngine(deps());
    const s = mkState();
    const r = eng.replan(s);
    const t = eng.tidy({ ...s, assignments: r.assignments, leftover: r.leftover }, 0);
    expect(t.days.length).toBe(2);
    const taxi = await eng.resolveTaxi({ places: [place('a', 41, 29, { countryCode: 'JP' })], stays: [stay('s', 41, 29)] }, 'USD');
    expect(taxi.base).toBeGreaterThan(0);
  });

  it('prices every driven leg with the tariff of the day start stay country (taxiByDay)', () => {
    const eng = createTripEngine(deps());
    const base = mkState({
      places: [place('a', 40.0, 10.0, { countryCode: 'TR' }), place('b', 40.3, 10.3, { countryCode: 'GR' }), place('c', 40.31, 10.31, { countryCode: 'GR' })],
      stays: [stay('s1', 40.001, 10.001), stay('s2', 40.301, 10.301, 1)],
      settings: settings({ days: 3, walkLimitMin: 1, taxi: { base: 1, perKm: 0.1, perMin: 0, minimum: 1 } }),
    });
    const arr = [{ placeIds: ['a'], locked: false }, { placeIds: [], locked: false }, { placeIds: ['b', 'c'], locked: false }];
    const flat = eng.reschedule(base, arr, []);
    const mixed = eng.reschedule({ ...base, taxiByDay: [
      { base: 1, perKm: 0.1, perMin: 0, minimum: 1 },
      { base: 1, perKm: 0.1, perMin: 0, minimum: 1 },
      { base: 50, perKm: 5, perMin: 0, minimum: 50 },
    ] }, arr, []);
    expect(mixed.days[0]!.cost).toBe(flat.days[0]!.cost); // day 1 starts at the first stay: unchanged
    expect(mixed.days[2]!.cost).toBeGreaterThan(flat.days[2]!.cost * 10);
    expect(mixed.totals.cost).toBeCloseTo(mixed.days.reduce((n, d) => n + d.cost, 0), 6);
    expect(eng.replan({ ...base, taxiByDay: [base.settings.taxi, base.settings.taxi, base.settings.taxi] }).totals.cost).toBeGreaterThanOrEqual(0);
  });
});
