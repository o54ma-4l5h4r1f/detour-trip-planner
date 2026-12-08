import { describe, expect, it } from 'vitest';
import type { Place } from '@detour/shared';
import { countByCategory, countByCity, countByCountry, filterPlaces, pinState, selectScope, type SelectionState } from './selectors';

const mk = (id: string, cc: string, city: string, category: Place['category'] = 'food', mustSee = false): Place => ({
  id,
  name: `Place ${id}`,
  countryCode: cc,
  city,
  coords: { lat: 1, lng: 1 },
  coordsSource: 'export',
  mapsUrl: '',
  category,
  categorySource: 'guess',
  mustSee,
  source: 'import',
});

const places = [
  mk('1', 'AA', 'North'),
  mk('2', 'AA', 'North', 'cafe', true),
  mk('3', 'AA', 'South', 'nature'),
  mk('4', 'BB', 'East'),
];
const state = (over: Partial<SelectionState> = {}): SelectionState => ({ places, countries: {}, cities: {}, cats: {}, ...over });

describe('counts', () => {
  it('sorts countries and cities by count', () => {
    expect(countByCountry(places)).toEqual([['AA', 3], ['BB', 1]]);
    expect(countByCity(places, 'AA')).toEqual([['North', 2], ['South', 1]]);
  });
  it('counts categories within the selection', () => {
    expect(countByCategory(state()).length).toBe(3);
    const sel = state({ countries: { BB: true }, cities: { 'BB|East': true } });
    expect(countByCategory(sel)).toEqual([['food', 1]]);
  });
});

describe('scope', () => {
  it('is everything when no country is selected', () => {
    expect(selectScope(state())).toHaveLength(4);
  });
  it('narrows by country, city and type', () => {
    const s = state({ countries: { AA: true }, cities: { 'AA|North': true, 'AA|South': false } });
    expect(selectScope(s).map((p) => p.id)).toEqual(['1', '2']);
    expect(selectScope({ ...s, cats: { cafe: true } }).map((p) => p.id)).toEqual(['2']);
  });
});

describe('pinState', () => {
  const s = state({ countries: { AA: true }, cities: { 'AA|North': true } });
  it('classifies pins', () => {
    expect(pinState(s, places[0]!)).toBe('active');
    expect(pinState(s, places[1]!)).toBe('must');
    expect(pinState(s, places[2]!)).toBe('hollow');
    expect(pinState(s, places[3]!)).toBe('off');
    expect(pinState(state(), places[1]!)).toBe('must');
  });
});

describe('filterPlaces', () => {
  it('searches name, city and country name, diacritics-insensitively', () => {
    const p = [mk('1', 'AA', 'Çankaya'), mk('2', 'AA', 'Other')];
    expect(filterPlaces(state({ places: p }), 'cankaya', () => 'Aland').map((x) => x.id)).toEqual(['1']);
    expect(filterPlaces(state({ places: p }), 'aland', () => 'Aland')).toHaveLength(2);
  });
});
