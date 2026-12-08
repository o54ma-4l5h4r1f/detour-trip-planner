import { MemoryCache } from '@detour/providers';
import type { Place } from '@detour/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTripEngine } from '../engine';
import { fakeRouting, grid } from '../engine/testkit';
import { setEngine } from './engine';
import { hydrate, STORAGE_KEY } from './persist';
import { useStore } from './store';
import { selectDayViews, selectPlaceDay } from './tripSelectors';
import { resetTripRuntime } from './tripSlice';

const stats = { total: 0, withCoords: 0, recoveredFromUrl: 0, unresolved: 0, duplicatesRemoved: 0, missingCountry: 0, skipped: 0 };
const places = (n: number): Place[] => grid(n).map((p) => ({ ...p, countryCode: 'AA', city: 'Testville' }));
const S = () => useStore.getState();
const flush = (ms = 20) => new Promise((r) => setTimeout(r, ms));

function mkEngine(routing = fakeRouting()) {
  return createTripEngine({
    routing,
    weather: { days: async () => [] },
    fx: { rates: async (b: string) => ({ base: b, rates: {} as Record<string, number> }) },
    cache: new MemoryCache(),
  });
}

function open(n = 12) {
  S().loadImport(places(n), [], stats);
  S().toggleCountry('AA');
  S().setStep('setup');
}

beforeEach(() => {
  setEngine(mkEngine());
  useStore.getState().startOver();
});
afterEach(() => {
  resetTripRuntime();
  setEngine(null);
  vi.unstubAllGlobals();
});

describe('trip slice', () => {
  it('entering Setup creates a default stay and a plan synchronously', () => {
    open();
    expect(S().stays).toHaveLength(1);
    expect(S().stays[0]).toMatchObject({ name: 'Your stay', fromNight: 0 });
    expect(S().plan?.days).toHaveLength(3);
    expect(S().plan!.totals.stops + S().leftover.length).toBe(12);
  });

  it('a setup change replans', () => {
    open();
    S().setDays(4);
    expect(S().settings.days).toBe(4);
    expect(S().plan?.days).toHaveLength(4);
    const before = S().plan;
    S().setPace('packed');
    expect(S().plan).not.toBe(before);
    expect(S().settings.pace).toBe('packed');
    S().setBudget(null);
    expect(S().settings.transportBudget).toBeNull();
  });

  it('a locked day survives a setup change', () => {
    open();
    S().toggleLock(0);
    const locked = [...S().assignments[0]!.placeIds];
    expect(locked.length).toBeGreaterThan(0);
    S().setWalkLimit(45);
    S().setPace('relaxed');
    S().setDays(5);
    expect(S().assignments[0]!.locked).toBe(true);
    expect(S().assignments[0]!.placeIds).toEqual(locked);
  });

  it('manual moves do not replan, mark manual edits, and report lateness when a day is overfilled', () => {
    open(16);
    S().setDays(2);
    const before = S().assignments.map((d) => [...d.placeIds]);
    const all = [...before.flat(), ...S().leftover];
    for (const id of all) S().movePlaceTo(id, 0);
    expect(S().manualEdits).toBe(true);
    expect(S().assignments[0]!.placeIds).toHaveLength(all.length);
    expect(S().assignments[1]!.placeIds).toHaveLength(0);
    expect(S().plan!.days[0]!.lateMin).toBeGreaterThan(0);
    expect(selectDayViews(S())[0]!.lateMin).toBeGreaterThan(0);
    S().movePlaceTo(all[0]!, -1);
    expect(S().leftover).toContain(all[0]);
    expect(selectPlaceDay(all[0]!)(S())).toBe(-1);
    S().replanNow();
    expect(S().manualEdits).toBe(false);
  });

  it('dwell override has a 15 minute floor and nudge reorders without replanning', () => {
    open();
    const id = S().assignments[0]!.placeIds[0]!;
    S().setDwell(id, 5);
    expect(S().dwellOverrides[id]).toBe(15);
    const second = S().assignments[0]!.placeIds[1];
    if (second) {
      S().nudgePlace(id, 1);
      expect(S().assignments[0]!.placeIds[1]).toBe(id);
    }
  });

  it('addDiscovered leaves existing days identical and removeDiscovered takes it away', () => {
    open();
    const days = S().assignments.map((d) => [...d.placeIds]);
    const extra: Place = { ...places(1)[0]!, id: 'disc:1', name: 'New spot', coords: { lat: 40.001, lng: 10.001 } };
    S().addDiscovered(extra);
    expect(S().assignments.map((d) => d.placeIds)).toEqual(days);
    expect(S().leftover).toContain('disc:1');
    expect(S().hold).toContain('disc:1');
    expect(S().places.find((p) => p.id === 'disc:1')?.source).toBe('discover');
    S().removeDiscovered('disc:1');
    expect(S().leftover).not.toContain('disc:1');
    expect(S().assignments.map((d) => d.placeIds)).toEqual(days);
  });

  it('resizing days grows with empty days and shrinks into the leftover', () => {
    open();
    S().setDays(5);
    expect(S().assignments).toHaveLength(5);
    S().setDays(1);
    expect(S().assignments).toHaveLength(1);
    expect(S().plan!.totals.stops + S().leftover.length).toBe(12);
    S().setDays(99);
    expect(S().settings.days).toBe(10);
  });

  it('adds, moves and removes stays; from-night is clamped and never collides', () => {
    open();
    S().setDays(5);
    S().startPick(null);
    S().placeStay({ name: 'Custom stay', coords: { lat: 40.01, lng: 10.01 } });
    expect(S().stays).toHaveLength(2);
    expect(S().stays[1]!.fromNight).toBeGreaterThanOrEqual(1);
    expect(S().pick).toBeNull();
    S().setStayFromNight(1, 99);
    expect(S().stays[1]!.fromNight).toBe(3);
    S().setStayFromNight(1, 1);
    expect(S().stays[1]!.fromNight).toBe(1);
    // dragging detaches a place link
    S().stayHere('p3');
    expect(S().stays[0]!.placeId).toBe('p3');
    expect(S().assignments.flatMap((d) => d.placeIds)).not.toContain('p3');
    S().moveStayTo(0, { lat: 40.02, lng: 10.02 });
    expect(S().stays[0]).toMatchObject({ name: 'Custom stay', coords: { lat: 40.02, lng: 10.02 } });
    expect(S().stays[0]!.placeId).toBeUndefined();
    expect(S().assignments.flatMap((d) => d.placeIds).concat(S().leftover)).toContain('p3');
    S().removeStay(1);
    expect(S().stays).toHaveLength(1);
    // a short trip cannot hold a second stay
    S().setDays(2);
    S().startPick(null);
    S().placeStay({ name: 'X', coords: { lat: 40, lng: 10 } });
    expect(S().stays).toHaveLength(1);
  });

  it('Esc during a keyboard move restores the stay', () => {
    open();
    const orig = S().stays[0]!;
    S().startPick(0);
    S().moveStayTo(0, { lat: 40.5, lng: 10.5 });
    expect(S().stays[0]!.coords.lat).toBe(40.5);
    S().cancelPick();
    expect(S().stays[0]).toEqual(orig);
    expect(S().pick).toBeNull();
  });

  it('changing the selection resets stays and locks; the same selection keeps them', () => {
    open();
    S().toggleLock(0);
    S().setStep('explore');
    S().setStep('setup');
    expect(S().assignments[0]!.locked).toBe(true);
    S().toggleCity('AA|Testville');
    S().toggleCity('AA|Testville');
    S().setStep('explore');
    S().setStep('plan');
    expect(S().step).toBe('plan');
    S().setStep('explore');
    S().toggleCategory('food');
    S().setStep('setup'); // empty scope: refused
    expect(S().step).toBe('explore');
  });

  it('background refinement replans on Setup and only reschedules after manual edits', async () => {
    open(8);
    expect(S().travelReal).toBe(false);
    await flush(60);
    expect(S().travelReal).toBe(true);
    // manual edit, then refinement of a new stay position: no replan
    S().movePlaceTo(S().assignments[0]!.placeIds[0]!, 1);
    const order = S().assignments.map((d) => [...d.placeIds]);
    S().moveStayTo(0, { lat: 40.004, lng: 10.004 });
    await flush(60);
    expect(S().assignments.map((d) => d.placeIds).flat().sort()).toEqual(order.flat().sort());
  });

  it('survives a router that is down: estimates stay', async () => {
    setEngine(mkEngine(fakeRouting({ fail: () => new Error('down') })));
    open(6);
    await flush(30);
    expect(S().plan).not.toBeNull();
    expect(S().travelReal).toBe(false);
  });
});

describe('hydrate', () => {
  it('recomputes the plan from the saved settings, stays and order', () => {
    open();
    S().setDays(4);
    S().movePlaceTo(S().assignments[0]!.placeIds[0]!, -1);
    const saved = {
      places: S().places,
      unresolved: [],
      importStats: null,
      countries: S().countries,
      cities: S().cities,
      cats: {},
      stayCandidates: [],
      stays: S().stays,
      settings: S().settings,
      assignments: S().assignments,
      leftover: S().leftover,
      dwellOverrides: {},
      hold: [],
      scopeKey: S().scopeKey,
      manualEdits: true,
      pinMode: 'numbers',
      step: 'setup',
    };
    const order = S().assignments.map((d) => d.placeIds);
    S().startOver();
    expect(S().plan).toBeNull();
    const store = new Map([[STORAGE_KEY, JSON.stringify(saved)]]);
    vi.stubGlobal('sessionStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: () => undefined, removeItem: () => undefined });
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined });
    hydrate();
    expect(S().step).toBe('setup');
    expect(S().settings.days).toBe(4);
    expect(S().plan?.days).toHaveLength(4);
    expect(S().assignments.map((d) => d.placeIds)).toEqual(order);
    expect(S().stays).toHaveLength(1);
  });
});

describe('scope stability', () => {
  const mixed = (): Place[] => places(12).map((p, i) => ({ ...p, category: i < 6 ? ('food' as const) : ('culture' as const) }));
  const inTrip = (): string[] => [...S().assignments.flatMap((a) => a.placeIds), ...S().leftover];
  const openFood = () => {
    S().loadImport(mixed(), [], stats);
    S().toggleCountry('AA');
    S().toggleCategory('food');
    S().setStep('setup');
  };

  it('a type change under an active type filter keeps the place and the manual edits', () => {
    openFood();
    expect(inTrip().sort()).toEqual(['p0', 'p1', 'p2', 'p3', 'p4', 'p5']);
    S().setStep('plan');
    const first = S().assignments.flatMap((a) => a.placeIds)[0]!;
    S().movePlaceTo('p5', 0);
    const stay = S().stays[0];
    const order = S().assignments.map((a) => [...a.placeIds]);
    expect(S().manualEdits).toBe(true);
    S().setStep('explore');
    S().setCategory(first, 'culture'); // no longer matches the filter
    S().setStep('plan');
    expect(inTrip()).toContain(first);
    expect(S().stays[0]).toEqual(stay);
    expect(S().assignments.map((a) => [...a.placeIds])).toEqual(order);
    expect(S().manualEdits).toBe(true);
    expect(S().plan?.assignments.flatMap((a) => a.placeIds)).toContain(first);
  });

  it('a place arriving in the scope through a type change goes to "didn\'t fit" and nothing else moves', () => {
    openFood();
    S().setStep('plan');
    S().movePlaceTo('p5', 0);
    const order = S().assignments.map((a) => [...a.placeIds]);
    S().setStep('explore');
    S().setCategory('p8', 'food');
    S().setStep('plan');
    expect(S().leftover).toContain('p8');
    expect(S().assignments.map((a) => [...a.placeIds])).toEqual(order);
  });

  it('an explicit filter change keeps stays and locks, drops places that left, queues new ones', () => {
    openFood();
    S().toggleLock(0);
    const stay = S().stays[0];
    const kept = [...S().assignments[0]!.placeIds];
    S().setStep('explore');
    S().toggleCategory('culture'); // food + culture
    S().setStep('setup');
    expect(S().stays[0]).toEqual(stay);
    expect(S().assignments[0]!.locked).toBe(true);
    expect(S().assignments[0]!.placeIds).toEqual(kept);
    expect(inTrip().sort()).toEqual(places(12).map((p) => p.id).sort());

    S().setStep('explore');
    S().toggleCategory('food'); // culture only
    S().setStep('setup');
    expect(S().stays[0]).toEqual(stay);
    expect(S().assignments[0]!.locked).toBe(true);
    expect(inTrip().sort()).toEqual(['p10', 'p11', 'p6', 'p7', 'p8', 'p9']);
  });

  it('a hand-edited plan is only re-timed when the selection changes', () => {
    openFood();
    S().setStep('plan');
    S().movePlaceTo('p5', 0);
    const day0 = [...S().assignments[0]!.placeIds];
    S().setStep('explore');
    S().toggleCategory('culture');
    S().setStep('plan');
    expect(S().manualEdits).toBe(true);
    expect(S().assignments[0]!.placeIds).toEqual(day0);
    expect(S().leftover).toEqual(expect.arrayContaining(['p6', 'p7']));
  });
});
