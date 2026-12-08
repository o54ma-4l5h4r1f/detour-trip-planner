import { beforeEach, describe, expect, it } from 'vitest';
import type { Place } from '@detour/shared';
import { useStore } from './store';

const p = (id: string, cc: string, city: string): Place => ({
  id,
  name: id,
  countryCode: cc,
  city,
  coords: { lat: 1, lng: 2 },
  coordsSource: 'export',
  mapsUrl: '',
  category: 'other',
  categorySource: 'guess',
  mustSee: false,
  source: 'import',
});
const stats = { total: 3, withCoords: 3, recoveredFromUrl: 0, unresolved: 0, duplicatesRemoved: 0, missingCountry: 0, skipped: 0 };

beforeEach(() => {
  useStore.getState().startOver();
  useStore.getState().loadImport([p('a', 'AA', 'X'), p('b', 'AA', 'Y'), p('c', 'BB', 'Z')], [], stats);
});

describe('store actions', () => {
  it('selecting a country selects all its cities; deselecting clears them', () => {
    useStore.getState().toggleCountry('AA');
    expect(useStore.getState().cities).toEqual({ 'AA|X': true, 'AA|Y': true });
    useStore.getState().toggleCity('AA|Y');
    expect(useStore.getState().cities['AA|Y']).toBe(false);
    useStore.getState().toggleCountry('AA');
    expect(useStore.getState().countries.AA).toBe(false);
  });
  it('category override is recorded as manual', () => {
    useStore.getState().setCategory('a', 'cafe');
    expect(useStore.getState().places[0]).toMatchObject({ category: 'cafe', categorySource: 'manual' });
  });
  it('toggles must-see and records stay candidates once', () => {
    useStore.getState().toggleMustSee('c');
    expect(useStore.getState().places[2]?.mustSee).toBe(true);
    useStore.getState().addStayCandidate('a');
    useStore.getState().addStayCandidate('a');
    expect(useStore.getState().stayCandidates).toHaveLength(1);
  });
  it('startOver clears everything', () => {
    useStore.getState().toggleCountry('AA');
    useStore.getState().startOver();
    const s = useStore.getState();
    expect([s.places.length, Object.keys(s.countries).length, s.step]).toEqual([0, 0, 'import']);
  });
});
