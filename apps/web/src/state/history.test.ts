import { MemoryCache } from '@detour/providers';
import type { Place } from '@detour/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTripEngine } from '../engine';
import { fakeRouting, grid } from '../engine/testkit';
import { setEngine } from './engine';
import { clearHistory, COALESCE_MS, MAX_HISTORY, parseHistory, serializeHistory, setHistoryClock, useHistory } from './history';
import { HISTORY_KEY, hydrate, serializeState, STORAGE_KEY, writeHistory, writeState } from './persist';
import { useStore } from './store';
import { resetTripRuntime } from './tripSlice';

const stats = { total: 0, withCoords: 0, recoveredFromUrl: 0, unresolved: 0, duplicatesRemoved: 0, missingCountry: 0, skipped: 0 };
const S = () => useStore.getState();
const H = () => useHistory.getState();
const places = (n: number): Place[] => grid(n).map((p) => ({ ...p, name: `Cafe ${p.id}`, countryCode: 'AA', city: 'Testville' }));
const order = () => JSON.stringify([S().assignments.map((a) => a.placeIds), S().leftover]);

class FakeStorage {
  m = new Map<string, string>();
  quota = Infinity;
  get length(): number {
    return this.m.size;
  }
  key(i: number): string | null {
    return [...this.m.keys()][i] ?? null;
  }
  getItem(k: string): string | null {
    return this.m.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    const used = [...this.m.entries()].filter(([x]) => x !== k).reduce((n, [, x]) => n + x.length, 0);
    if (used + v.length > this.quota) throw new DOMException('full', 'QuotaExceededError');
    this.m.set(k, v);
  }
  removeItem(k: string): void {
    this.m.delete(k);
  }
}

let now = 1_000_000;
let ss: FakeStorage;
beforeEach(() => {
  setEngine(createTripEngine({ routing: fakeRouting(), weather: { days: async () => [] }, fx: { rates: async (b: string) => ({ base: b, rates: {} }) }, cache: new MemoryCache() }));
  now = 1_000_000;
  setHistoryClock(() => now);
  S().startOver();
  ss = new FakeStorage();
  vi.stubGlobal('sessionStorage', ss);
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined });
  S().loadImport(places(12), [], stats);
  S().toggleCountry('AA');
  S().setStep('plan');
});
afterEach(() => {
  resetTripRuntime();
  setEngine(null);
  setHistoryClock(null);
  vi.unstubAllGlobals();
});
/** Move time past the coalescing window so the next action is its own step. */
const tick = (ms = COALESCE_MS + 1): void => void (now += ms);

describe('undo / redo of manual edits', () => {
  it('starts empty: opening the trip is not an undo step', () => {
    expect(H().past).toHaveLength(0);
    S().undo();
    expect(S().plan).not.toBeNull();
  });

  it('undoes and redoes a move, restoring order, leftover and times', () => {
    const id = S().assignments[0]!.placeIds[0]!;
    const nm = S().places.find((p) => p.id === id)!.name;
    const o0 = order();
    const times0 = JSON.stringify(S().plan!.days);
    S().movePlaceTo(id, 1);
    const o1 = order();
    expect(o1).not.toBe(o0);
    expect(H().past[0]!.label).toBe(`move ${nm} to Day 2`);
    expect(H().toast?.text).toBe(`Moved ${nm} to Day 2`);
    S().undo();
    expect(order()).toBe(o0);
    expect(S().manualEdits).toBe(false);
    expect(JSON.stringify(S().plan!.days)).toBe(times0);
    expect(H().said).toBe(`Undid: move ${nm} to Day 2`);
    S().redo();
    expect(order()).toBe(o1);
    expect(S().manualEdits).toBe(true);
  });

  it('covers nudge, dwell, tidy, lock, replan', () => {
    const [a, b] = S().assignments[0]!.placeIds as [string, string];
    const cases: Array<() => void> = [
      () => S().nudgePlace(a, 1),
      () => S().setDwell(b, 120),
      () => S().tidyDay(1),
      () => S().toggleLock(0),
      () => S().movePlaceTo(a, -1),
      () => S().replanNow(),
    ];
    for (const act of cases) {
      tick();
      const snap = JSON.stringify([S().assignments, S().leftover, S().dwellOverrides, S().manualEdits]);
      const n = H().past.length;
      act();
      if (H().past.length === n) continue; // an action that changes nothing is not a step
      S().undo();
      expect(JSON.stringify([S().assignments, S().leftover, S().dwellOverrides, S().manualEdits])).toBe(snap);
      S().redo();
    }
    expect(H().past.length).toBeGreaterThanOrEqual(4);
  });

  it('covers must-see and type overrides', () => {
    const id = S().assignments[0]!.placeIds[0]!;
    const p0 = S().places.find((p) => p.id === id)!;
    S().toggleMustSee(id);
    expect(S().places.find((p) => p.id === id)!.mustSee).toBe(!p0.mustSee);
    tick();
    S().setCategory(id, 'food');
    expect(S().places.find((p) => p.id === id)).toMatchObject({ category: 'food', categorySource: 'manual' });
    S().undo();
    expect(S().places.find((p) => p.id === id)).toMatchObject({ category: p0.category, categorySource: p0.categorySource, mustSee: !p0.mustSee });
    S().undo();
    expect(S().places.find((p) => p.id === id)!.mustSee).toBe(p0.mustSee);
    S().redo();
    S().redo();
    expect(S().places.find((p) => p.id === id)).toMatchObject({ category: 'food', mustSee: !p0.mustSee });
  });

  it('covers adding and removing a Discover place', () => {
    const extra: Place = { ...places(1)[0]!, id: 'disc:1', name: 'New spot', coords: { lat: 40.001, lng: 10.001 } };
    const o0 = order();
    S().addDiscovered(extra);
    expect(S().leftover).toContain('disc:1');
    tick();
    S().removeDiscovered('disc:1');
    expect(S().places.some((p) => p.id === 'disc:1')).toBe(false);
    S().undo();
    expect(S().places.some((p) => p.id === 'disc:1')).toBe(true);
    expect(S().leftover).toContain('disc:1');
    S().undo();
    expect(S().places.some((p) => p.id === 'disc:1')).toBe(false);
    expect(order()).toBe(o0);
  });

  it('covers stays: add, move, from-night, remove', () => {
    S().setDays(5);
    tick();
    const staysAt = [JSON.stringify(S().stays)];
    S().startPick(null);
    S().placeStay({ name: 'Second', coords: { lat: 40.01, lng: 10.01 } });
    staysAt.push(JSON.stringify(S().stays));
    tick();
    S().setStayFromNight(1, 2);
    staysAt.push(JSON.stringify(S().stays));
    tick();
    S().moveStayTo(1, { lat: 40.02, lng: 10.02 });
    staysAt.push(JSON.stringify(S().stays));
    tick();
    S().removeStay(1);
    expect(S().stays).toHaveLength(1);
    for (let i = staysAt.length - 1; i >= 0; i--) {
      S().undo();
      expect(JSON.stringify(S().stays)).toBe(staysAt[i]);
    }
    expect(H().past).toHaveLength(1); // the days change
    S().redo();
    S().redo();
    expect(S().stays).toHaveLength(2);
  });

  it('every setup control is undoable and one undo restores the whole previous plan after the automatic re-plan', () => {
    const controls: Array<[() => void, () => unknown]> = [
      [() => S().setDays(4), () => S().settings.days],
      [() => S().setStartDate('2031-05-06'), () => S().settings.startDate],
      [() => S().setLeaveTime(600), () => S().settings.leaveTime],
      [() => S().setBackBy(1200), () => S().settings.backBy],
      [() => S().setWalkLimit(40), () => S().settings.walkLimitMin],
      [() => S().setPace('packed'), () => S().settings.pace],
      [() => S().setMealBreaks(false), () => S().settings.mealBreaks],
      [() => S().setBudget(50), () => S().settings.transportBudget],
    ];
    for (const [act, read] of controls) {
      tick();
      const was = read();
      const plan0 = order();
      act();
      expect(read()).not.toBe(was);
      S().undo();
      expect(read()).toBe(was);
      expect(order()).toBe(plan0);
      S().redo();
      expect(read()).not.toBe(was);
    }
  });

  it('keeps the taxi tariff out of the snapshots (it is derived)', () => {
    S().setPace('packed');
    expect(JSON.stringify(H().past[0]!.before)).not.toContain('perKm');
    const taxi = S().settings.taxi;
    S().undo();
    expect(S().settings.taxi).toEqual(taxi);
  });
});

describe('history rules', () => {
  it('coalesces rapid repeats of one control into one step, not slow ones', () => {
    const was = S().settings.walkLimitMin;
    for (const v of [25, 30, 35, 40]) {
      S().setWalkLimit(v);
      now += 100;
    }
    expect(H().past).toHaveLength(1);
    expect(H().past[0]!.label).toBe('change the walking limit');
    S().undo();
    expect(S().settings.walkLimitMin).toBe(was);
    S().redo();
    expect(S().settings.walkLimitMin).toBe(40);
    S().undo();
    tick();
    S().setWalkLimit(50);
    tick();
    S().setWalkLimit(60);
    expect(H().past).toHaveLength(2);
  });

  it('coalesced presses of + on one place are one step; another place is another', () => {
    const [a, b] = S().assignments[0]!.placeIds as [string, string];
    const d0 = S().plan!.days[0]!.stops.find((s) => s.placeId === a)!.dwellMin;
    for (let i = 1; i <= 3; i++) {
      S().setDwell(a, d0 + 15 * i);
      now += 150;
    }
    S().setDwell(b, 90);
    expect(H().past).toHaveLength(2);
    S().undo();
    S().undo();
    expect(S().dwellOverrides[a]).toBeUndefined();
  });

  it('drops a step that coalesces back to where it started', () => {
    const was = S().settings.startDate;
    S().setStartDate('2031-05-06');
    now += 50;
    S().setStartDate(was);
    expect(H().past).toHaveLength(0);
  });

  it('is bounded to 50 steps (oldest dropped)', () => {
    const id = S().assignments[0]!.placeIds[0]!;
    for (let i = 0; i < MAX_HISTORY + 10; i++) {
      tick();
      S().movePlaceTo(id, i % 2 === 0 ? 1 : 0);
    }
    expect(H().past).toHaveLength(MAX_HISTORY);
  });

  it('a new action clears redo', () => {
    const id = S().assignments[0]!.placeIds[0]!;
    S().movePlaceTo(id, 1);
    S().undo();
    expect(H().future).toHaveLength(1);
    tick();
    S().setPace('packed');
    expect(H().future).toHaveLength(0);
    S().redo();
    expect(S().settings.pace).toBe('packed');
  });

  it('a background update between the edit and its undo is neither undone nor lost', () => {
    const id = S().assignments[0]!.placeIds[0]!;
    S().movePlaceTo(id, 1);
    const moved = order();
    // enrichment brings new opening hours and a visit length for one place: the plan is re-timed
    S().applyEnrichment({ patches: { [id]: { visitMinutes: 20 } }, enrich: {} } as never);
    S().recomputePlan();
    expect(order()).toBe(moved);
    expect(H().past).toHaveLength(1);
    S().undo();
    expect(S().assignments.flatMap((a) => a.placeIds).concat(S().leftover).sort()).toEqual(S().places.map((p) => p.id).sort());
    expect(S().assignments[0]!.placeIds[0]).toBe(id);
    S().redo();
    expect(order()).toBe(moved);
  });

  it('drops places that no longer exist when restoring, and puts new ones into "didn\'t fit"', () => {
    const [a, b] = S().assignments[0]!.placeIds as [string, string];
    S().nudgePlace(a, 1);
    tick();
    S().movePlaceTo(b, -1);
    S().undo();
    // `a` and `b` disappear from the data (found to be wrong), a new place arrives
    useStore.setState({ places: S().places.filter((p) => p.id !== a) });
    S().undo();
    const ids = [...S().assignments.flatMap((x) => x.placeIds), ...S().leftover];
    expect(ids).not.toContain(a);
    expect(ids).toContain(b);
    expect(new Set(ids).size).toBe(ids.length);
    const extra: Place = { ...places(1)[0]!, id: 'late:1', name: 'Late', coords: { lat: 40.004, lng: 10.004 } };
    useStore.setState({ places: [...S().places, extra], cities: { ...S().cities, 'AA|Testville': true } });
    S().redo();
    expect([...S().assignments.flatMap((x) => x.placeIds), ...S().leftover]).toContain('late:1');
  });

  it('is cleared by import, start over and open trip', () => {
    S().setPace('packed');
    expect(H().past).toHaveLength(1);
    S().startOver();
    expect(H().past).toHaveLength(0);
    S().loadImport(places(6), [], stats);
    S().toggleCountry('AA');
    S().setStep('plan');
    S().setPace('packed');
    S().loadImport(places(6), [], stats);
    expect(H().past).toHaveLength(0);
    S().toggleCountry('AA');
    S().setStep('plan');
    S().setPace('packed');
    const t = JSON.parse(serializeState(S()));
    expect(t.assignments.length).toBeGreaterThan(0);
    S().loadTrip({ ...S(), manualEdits: false });
    expect(H().past).toHaveLength(0);
  });
});

describe('persistence', () => {
  it('survives a reload (hydrate) and still undoes', () => {
    const id = S().assignments[0]!.placeIds[0]!;
    const o0 = order();
    S().toggleMustSee(id);
    tick();
    S().movePlaceTo(id, 1);
    ss.setItem(STORAGE_KEY, serializeState(S()));
    expect(writeHistory(ss as unknown as Storage)).toBe(true);
    useStore.setState({ hydrated: false });
    clearHistory();
    hydrate();
    expect(H().past).toHaveLength(2);
    S().undo();
    S().undo();
    expect(order()).toBe(o0);
    expect(S().places.find((p) => p.id === id)!.mustSee).toBe(false);
    S().redo();
    expect(S().places.find((p) => p.id === id)!.mustSee).toBe(true);
  });

  it('a damaged history blob is ignored', () => {
    expect(parseHistory('{nope')).toEqual({ past: [], future: [] });
    expect(parseHistory(JSON.stringify({ v: 1, past: [{ label: 3 }, null] }))).toEqual({ past: [], future: [] });
  });

  it('is trimmed, then dropped, when the storage is full, and never blocks the trip itself', () => {
    const id = S().assignments[0]!.placeIds[0]!;
    for (let i = 0; i < 12; i++) {
      tick();
      S().movePlaceTo(id, i % 2 === 0 ? 1 : 0);
    }
    const full = serializeHistory().length;
    ss.quota = serializeState(S()).length + full / 2;
    expect(writeState(S(), ss as unknown as Storage)).toBe(true);
    expect(writeHistory(ss as unknown as Storage)).toBe(true);
    expect(H().past.length).toBeLessThan(12);
    expect(ss.m.has(STORAGE_KEY)).toBe(true);
    ss.quota = serializeState(S()).length + 10;
    writeHistory(ss as unknown as Storage);
    expect(ss.m.has(HISTORY_KEY)).toBe(false);
    expect(ss.m.has(STORAGE_KEY)).toBe(true);
  });

  it('is never written to localStorage', () => {
    const set = vi.fn();
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: set });
    S().setPace('packed');
    writeHistory(ss as unknown as Storage);
    expect(set).not.toHaveBeenCalled();
  });
});
