import { MemoryCache } from '@detour/providers';
import type { Place, PlaceDetails } from '@detour/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTripEngine } from '../engine';
import { fakeRouting, grid } from '../engine/testkit';
import { setEngine } from './engine';
import { useStore } from './store';
import { resetTripRuntime } from './tripSlice';

const stats = { total: 0, withCoords: 0, recoveredFromUrl: 0, unresolved: 0, duplicatesRemoved: 0, missingCountry: 0, skipped: 0 };
const mk = (n: number): Place[] => grid(n).map((p) => ({ ...p, countryCode: 'AA', city: 'Testville' }));
const S = () => useStore.getState();
const CLOSED = [[], [], [], [], [], [], []] as unknown as NonNullable<PlaceDetails['hours']>;
const det = (over: Partial<PlaceDetails> = {}): PlaceDetails =>
  ({
    placeId: 'osm:node/1', name: 'x', address: '', coords: { lat: 1, lng: 2 }, category: 'culture', providerTypes: [],
    rating: null, ratingCount: null, priceLevel: null, hours: CLOSED, visitMinutes: 40, photos: [], indoor: true,
    mapsUrl: '', resolved: true, matchConfidence: 0.9, ...over,
  }) as PlaceDetails;

let eng: ReturnType<typeof createTripEngine>;
beforeEach(() => {
  eng = createTripEngine({
    routing: fakeRouting(),
    weather: { days: async () => [] },
    fx: { rates: async (b: string) => ({ base: b, rates: {} as Record<string, number> }) },
    cache: new MemoryCache(),
  });
  setEngine(eng);
  S().startOver();
});
afterEach(() => {
  resetTripRuntime();
  setEngine(null);
});

function open(step: 'setup' | 'plan') {
  S().loadImport(mk(12), [], stats);
  S().toggleCountry('AA');
  S().setStep(step);
}
const closedBatch = (ids: string[]) => ({ details: ids.map((id) => ({ id, d: det() })) });

describe('applyEnrichment and the plan', () => {
  it('Setup, no manual edits: one replan per batch (not per place)', () => {
    open('setup');
    const replan = vi.spyOn(eng, 'replan');
    const resched = vi.spyOn(eng, 'reschedule');
    S().applyEnrichment(closedBatch(['p0', 'p1', 'p2']));
    expect(replan).toHaveBeenCalledTimes(1);
    expect(resched).not.toHaveBeenCalled();
    expect(S().places.find((p) => p.id === 'p0')?.hours).toEqual(CLOSED);
  });

  it('Plan step: only re-times, the order stays; a new warning shows up', () => {
    open('plan');
    const before = S().assignments.map((a) => [...a.placeIds]);
    const victim = before[0]![0]!;
    const replan = vi.spyOn(eng, 'replan');
    S().applyEnrichment(closedBatch([victim]));
    expect(replan).not.toHaveBeenCalled();
    expect(S().assignments.map((a) => a.placeIds)).toEqual(before);
    const stop = S().plan!.days.flatMap((d) => d.stops).find((st) => st.placeId === victim)!;
    expect(stop.warnings.length).toBeGreaterThan(0);
  });

  it('after a manual edit even Setup only re-times', () => {
    open('setup');
    S().nudgePlace(S().assignments[0]!.placeIds[1]!, -1);
    expect(S().manualEdits).toBe(true);
    const order = S().assignments.map((a) => [...a.placeIds]);
    const replan = vi.spyOn(eng, 'replan');
    S().applyEnrichment(closedBatch(order[0]!));
    expect(replan).not.toHaveBeenCalled();
    expect(S().assignments.map((a) => a.placeIds)).toEqual(order);
  });

  it('data for places outside the plan does not recompute it', () => {
    open('plan');
    const plan = S().plan;
    S().applyEnrichment({ city: [{ id: 'p0', geo: { region: 'R' } }] });
    expect(S().plan).toBe(plan);
  });

  it('a manual category survives and stays manual', () => {
    open('plan');
    S().setCategory('p3', 'viewpoint');
    S().applyEnrichment({ details: [{ id: 'p3', d: det({ category: 'food' }) }] });
    expect(S().places.find((p) => p.id === 'p3')).toMatchObject({ category: 'viewpoint', categorySource: 'manual' });
  });

  it('a renamed city keeps the selection and the scope (no plan reset)', () => {
    const ps = mk(12).map((p) => ({ ...p, city: 'Area 1' }));
    S().loadImport(ps, [], stats);
    S().toggleCountry('AA');
    S().setStep('plan');
    const key = S().scopeKey;
    const order = S().assignments.map((a) => a.placeIds);
    S().applyEnrichment({ city: ps.map((p) => ({ id: p.id, geo: { city: 'Newtown' } })) });
    expect(S().cities).toEqual({ 'AA|Newtown': true });
    expect(S().scopeKey).not.toBe(key); // the key carries the selection flags, which moved with the rename
    expect(S().scopeKey).toContain('AA|Newtown');
    S().setStep('explore');
    S().setStep('plan');
    expect(S().assignments.map((a) => a.placeIds)).toEqual(order);
  });

  it('a place found by name joins "didn\'t fit" without moving anything; "not right" removes it again', () => {
    const u: Place = { ...grid(1, 'u')[0]!, id: 'ftid:u', coords: null, coordsSource: 'none', countryCode: undefined };
    S().loadImport(mk(12), [u], stats);
    S().toggleCountry('AA');
    S().setStep('plan');
    const order = S().assignments.map((a) => [...a.placeIds]);
    // cities of located places are filled later; here the country comes with the lookup and the city is selected
    S().applyEnrichment({ resolved: [{ id: 'ftid:u', d: det({ coords: { lat: 40.01, lng: 10.01 }, countryCode: 'AA', hours: null }) }] });
    const p = S().places.find((x) => x.id === 'ftid:u')!;
    expect(p.coordsSource).toBe('lookup');
    expect(S().unresolved).toHaveLength(0);
    expect(S().assignments.map((a) => a.placeIds)).toEqual(order);
    S().unlocate('ftid:u');
    expect(S().places.some((x) => x.id === 'ftid:u')).toBe(false);
    expect(S().unresolved.map((x) => x.id)).toEqual(['ftid:u']);
    expect(S().enrich['ftid:u']?.resolved).toBe('none');
    expect(S().plan!.leftover).not.toContain('ftid:u');
  });
});
