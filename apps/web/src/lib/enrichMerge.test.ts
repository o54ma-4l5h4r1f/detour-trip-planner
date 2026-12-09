import type { Place, PlaceDetails } from '@detour/shared';
import { describe, expect, it } from 'vitest';
import {
  applyCity,
  applyDetails,
  migrateSelection,
  needsCity,
  reduceEnrichment,
  safeHttpUrl,
  safePhoto,
  unlocatePlace,
  type EnrichInput,
} from './enrichMerge';

const place = (id: string, over: Partial<Place> = {}): Place => ({
  id,
  name: `Test ${id}`,
  coords: { lat: 10, lng: 20 },
  coordsSource: 'export',
  mapsUrl: 'https://www.google.com/maps?cid=1',
  category: 'other',
  categorySource: 'guess',
  mustSee: false,
  source: 'import',
  countryCode: 'AA',
  city: 'Alpha',
  ...over,
});

const det = (over: Partial<PlaceDetails> = {}): PlaceDetails => ({
  placeId: 'osm:node/1',
  name: 'x',
  address: '',
  coords: { lat: 10, lng: 20 },
  category: 'food',
  providerTypes: [],
  rating: null,
  ratingCount: null,
  priceLevel: null,
  hours: [[{ open: 540, close: 1080 }], [], [], [], [], [], []],
  visitMinutes: 55,
  photos: ['https://upload.wikimedia.org/wikipedia/commons/a/ab/Test.jpg'],
  indoor: true,
  mapsUrl: '',
  resolved: true,
  matchConfidence: 0.9,
  ...over,
});

const input = (places: Place[], unresolved: Place[] = [], over: Partial<EnrichInput> = {}): EnrichInput => ({
  places,
  unresolved,
  enrich: {},
  countries: {},
  cities: {},
  ...over,
});

describe('applyDetails', () => {
  it('takes category, hours, visit minutes, photos and website from a confident match', () => {
    const r = applyDetails(place('a'), det({ website: 'https://example.org/x' }));
    expect(r.place).toMatchObject({ category: 'food', categorySource: 'provider', visitMinutes: 55 });
    expect(r.place.hours?.[0]).toEqual([{ open: 540, close: 1080 }]);
    expect(r.place.photos).toHaveLength(1);
    expect((r.place as { website?: string }).website).toBe('https://example.org/x');
    expect(r.timingChanged).toBe(true);
  });
  it('never overwrites a manual category', () => {
    const r = applyDetails(place('a', { category: 'viewpoint', categorySource: 'manual' }), det());
    expect(r.place.category).toBe('viewpoint');
    expect(r.place.categorySource).toBe('manual');
    expect(r.place.visitMinutes).toBe(55);
  });
  it('keeps the guess when the provider only says "other"', () => {
    const r = applyDetails(place('a', { category: 'cafe' }), det({ category: 'other' }));
    expect(r.place.category).toBe('cafe');
    expect(r.place.categorySource).toBe('guess');
  });
  it('records "known place without hours" as null and drops hostile links', () => {
    const r = applyDetails(place('a'), det({ hours: null, website: 'javascript:alert(1)', photos: ['javascript:x', 'https://evil.example/a.jpg', 'http://upload.wikimedia.org/a.jpg'] }));
    expect(r.place.hours).toBeNull();
    expect(r.place.photos).toBeUndefined();
    expect((r.place as { website?: string }).website).toBeUndefined();
  });
  it('safe url helpers', () => {
    expect(safeHttpUrl('data:text/html,x')).toBeUndefined();
    expect(safeHttpUrl('https://a.example/p?q=1')).toBe('https://a.example/p?q=1');
    expect(safePhoto('https://commons.wikimedia.org/wiki/Special:FilePath/A.jpg')).toBeDefined();
  });
});

describe('reduceEnrichment', () => {
  it('confident match -> done, low confidence -> none and the guess stays', () => {
    const o = reduceEnrichment(input([place('a'), place('b')]), {
      details: [
        { id: 'a', d: det({ matchConfidence: 0.6 }) },
        { id: 'b', d: det({ matchConfidence: 0.59 }) },
      ],
    });
    expect(o.enrich.a?.details).toBe('done');
    expect(o.enrich.b?.details).toBe('none');
    expect(o.places[0]?.category).toBe('food');
    expect(o.places[1]?.category).toBe('other');
    expect(o.places[1]?.hours).toBeUndefined();
    expect(o.timingChanged).toEqual(['a']);
  });
  it('a failed lookup is an error (retried later), unknown ids are ignored', () => {
    const o = reduceEnrichment(input([place('a')]), { details: [{ id: 'a', d: null }, { id: 'zzz', d: det() }] });
    expect(o.enrich.a?.details).toBe('error');
    expect(o.enrich.zzz).toBeUndefined();
  });
  it('a name-only place found by name moves onto the map, flagged as a lookup', () => {
    const u = place('ftid:1', { coords: null, coordsSource: 'none', countryCode: undefined, city: undefined, cid: '123' });
    const o = reduceEnrichment(input([place('a')], [u]), {
      resolved: [{ id: 'ftid:1', d: det({ coords: { lat: 1, lng: 2 }, countryCode: 'BB', matchConfidence: 0.7 }) }],
    });
    expect(o.unresolved).toHaveLength(0);
    const p = o.places.find((x) => x.id === 'ftid:1')!;
    expect(p).toMatchObject({ coordsSource: 'lookup', coords: { lat: 1, lng: 2 }, countryCode: 'BB', category: 'food' });
    expect(p.mapsUrl).toBe('https://www.google.com/maps?cid=123');
    expect(o.located).toHaveLength(1);
  });
  it('a weak name hit is not put on the map', () => {
    const u = place('ftid:1', { coords: null, coordsSource: 'none' });
    const o = reduceEnrichment(input([], [u]), { resolved: [{ id: 'ftid:1', d: det({ matchConfidence: 0.3 }) }] });
    expect(o.unresolved).toHaveLength(1);
    expect(o.enrich['ftid:1']?.resolved).toBe('none');
  });
  it('unlocatePlace puts the place back without coordinates', () => {
    const back = unlocatePlace(place('a', { coordsSource: 'lookup' }));
    expect(back).toMatchObject({ coords: null, coordsSource: 'none' });
    expect(back.city).toBeUndefined();
  });
});

describe('city lookups and selection migration', () => {
  it('only placeholders are replaced; missing region and country are filled', () => {
    expect(needsCity(place('a'))).toBe(false);
    expect(needsCity(place('a', { city: 'Area 2' }))).toBe(true);
    expect(needsCity(place('a', { countryCode: undefined }))).toBe(true);
    expect(applyCity(place('a'), { city: 'Other', region: 'R' })).toMatchObject({ city: 'Alpha', region: 'R' });
    expect(applyCity(place('a', { city: 'Area 1' }), { city: 'Bravo' }).city).toBe('Bravo');
  });

  it('a selected city chip that gets renamed stays selected (and the old key disappears)', () => {
    const before = [place('a', { city: 'Area 1' }), place('b', { city: 'Area 1' }), place('c', { city: 'Gamma' })];
    const o = reduceEnrichment(input(before, [], { countries: { AA: true }, cities: { 'AA|Area 1': true, 'AA|Gamma': false } }), {
      city: [{ id: 'a', geo: { city: 'Bravo' } }, { id: 'b', geo: { city: 'Bravo' } }],
    });
    expect(o.cities['AA|Bravo']).toBe(true);
    expect('AA|Area 1' in o.cities).toBe(false);
    expect(o.cities['AA|Gamma']).toBe(false);
  });
  it('an unselected city stays unselected after a rename', () => {
    const before = [place('a', { city: 'Area 1' })];
    const out = migrateSelection(before, [place('a', { city: 'Bravo' })], { countries: { AA: true }, cities: { 'AA|Area 1': false } });
    expect(out.cities).toEqual({ 'AA|Bravo': false });
  });
  it('a selected key wins when the new key already exists', () => {
    const out = migrateSelection(
      [place('a', { city: 'Area 1' }), place('b', { city: 'Bravo' })],
      [place('a', { city: 'Bravo' }), place('b', { city: 'Bravo' })],
      { countries: { AA: true }, cities: { 'AA|Area 1': true, 'AA|Bravo': false } },
    );
    expect(out.cities).toEqual({ 'AA|Bravo': true });
  });
  it('a place that gains its country carries the "no country" selection over', () => {
    const out = migrateSelection([place('a', { countryCode: undefined })], [place('a', { countryCode: 'BB' })], {
      countries: { '??': true },
      cities: { '??|Alpha': true },
    });
    expect(out.countries).toEqual({ BB: true });
    expect(out.cities).toEqual({ 'BB|Alpha': true });
  });
});

describe('streamed (provisional) details', () => {
  const st = (places: Place[]): EnrichInput => input(places, [], { countries: { AA: true } });
  it('a provisional answer fills in data but leaves the status; the final one settles it', () => {
    const a = place('a');
    const d = det({ photos: ['https://commons.wikimedia.org/wiki/Special:FilePath/A.jpg?width=640'], photoCredits: ['https://commons.wikimedia.org/wiki/File:A.jpg'], popularity: 61.4 });
    const early = reduceEnrichment({ ...st([a]), enrich: { a: { details: 'pending' } } }, { details: [{ id: 'a', d, final: false }] });
    expect(early.places[0]).toMatchObject({ category: 'food', photoCredits: ['https://commons.wikimedia.org/wiki/File:A.jpg'], popularity: 61 });
    expect(early.enrich.a?.details).toBe('pending');
    const fin = reduceEnrichment({ ...st(early.places), enrich: early.enrich }, { details: [{ id: 'a', d, final: true }] });
    expect(fin.enrich.a?.details).toBe('done');
    expect(fin.timingChanged).toEqual([]); // nothing new the second time: no extra re-plan
  });

  it('a weak provisional answer changes nothing; a final null is "none", not an error; no flag keeps the old meaning', () => {
    const a = place('a');
    const weak = reduceEnrichment(st([a]), { details: [{ id: 'a', d: det({ matchConfidence: 0.4 }), final: false }] });
    expect(weak.places[0]).toBe(a);
    expect(weak.enrich.a).toBeUndefined();
    expect(reduceEnrichment(st([a]), { details: [{ id: 'a', d: null, final: true }] }).enrich.a?.details).toBe('none');
    expect(reduceEnrichment(st([a]), { details: [{ id: 'a', d: null }] }).enrich.a?.details).toBe('error');
  });

  it('a manual category survives every streamed answer; credits stay parallel to the photos that pass the safety filter', () => {
    const m = place('m', { category: 'viewpoint', categorySource: 'manual' });
    const d = det({ category: 'food', photos: ['https://evil.example/x.jpg', 'https://commons.wikimedia.org/wiki/Special:FilePath/B.jpg'], photoCredits: ['https://evil.example/c', 'https://commons.wikimedia.org/wiki/File:B.jpg'] });
    const r = applyDetails(m, d).place;
    expect(r).toMatchObject({ category: 'viewpoint', categorySource: 'manual', photos: ['https://commons.wikimedia.org/wiki/Special:FilePath/B.jpg'], photoCredits: ['https://commons.wikimedia.org/wiki/File:B.jpg'] });
  });
});

import { applyGoogle, stripGoogle } from './enrichMerge';
import { exportTrip } from './tripFile';

describe('Google content on saved places', () => {
  const place = (over: Partial<Place> = {}): Place => ({
    id: 'g1', name: 'Test Cafe', coords: { lat: 41, lng: 29 }, coordsSource: 'export', mapsUrl: 'https://www.google.com/maps?cid=1', category: 'cafe',
    categorySource: 'guess', mustSee: false, source: 'import', ...over,
  });
  const week = [0, 1, 2, 3, 4, 5, 6].map(() => [{ open: 540, close: 1020 }]) as never;
  const gd = (over: Partial<PlaceDetails> = {}): PlaceDetails =>
    ({ placeId: 'ChIJ1', name: 'Test Cafe', address: '', coords: { lat: 41, lng: 29 }, category: 'cafe', providerTypes: [], rating: 4.6, ratingCount: 2310, priceLevel: 2, hours: week, visitMinutes: 40, photos: ['places/ChIJ1/photos/A'], indoor: true, mapsUrl: '', resolved: true, source: 'google', matchConfidence: 0.9, ...over }) as PlaceDetails;

  it('applyGoogle lays rating, price and hours over the place and marks the hours', () => {
    const r = applyGoogle(place(), gd());
    expect(r.place).toMatchObject({ rating: 4.6, ratingCount: 2310, priceLevel: 2, hoursSource: 'google', category: 'cafe' });
    expect(r.place.photos).toBeUndefined();
    expect(r.timingChanged).toBe(true);
  });
  it('keeps keyless hours when Google has none, and reports no timing change for rating-only news', () => {
    const own = place({ hours: week });
    const r = applyGoogle(own, gd({ hours: null }));
    expect(r.place.hours).toBe(own.hours);
    expect(r.place.hoursSource).toBeUndefined();
    expect(r.timingChanged).toBe(false);
  });
  it('a low-confidence match changes nothing through reduceEnrichment', () => {
    const s = { places: [place()], unresolved: [], enrich: {}, countries: {}, cities: {} };
    const out = reduceEnrichment(s, { google: [{ id: 'g1', d: gd({ matchConfidence: 0.4 }) }] });
    expect(out.places[0]).toBe(s.places[0]);
  });
  it('stripGoogle and exportTrip drop rating, price and Google hours; the place itself stays', () => {
    const g = applyGoogle(place(), gd()).place;
    const s = stripGoogle(g);
    expect(s).toMatchObject({ id: 'g1', name: 'Test Cafe' });
    expect(s).not.toHaveProperty('rating');
    expect(s).not.toHaveProperty('priceLevel');
    expect(s).not.toHaveProperty('hours');
    const kept = stripGoogle(place({ hours: week, rating: 4 }));
    expect(kept.hours).toBe(week); // keyless hours are not Google's
    const file = exportTrip({
      places: [g], unresolved: [], countries: {}, cities: {}, cats: {}, stays: [], settings: { days: 1, startDate: '2030-01-01' } as never,
      assignments: [], leftover: [], dwellOverrides: {}, enrich: { g1: { details: 'done', city: 'done' } }, stayCandidates: [], manualEdits: false, importStats: null,
    });
    const json = JSON.stringify(file);
    expect(json).not.toMatch(/rating|priceLevel|hoursSource|"hours"/);
    expect(file.places[0]?.name).toBe('Test Cafe');
    expect(file.enrich.g1).toEqual({ city: 'done' }); // keyless lookup runs again for the hours
  });
  it('googleClear (sign-out) removes everything and re-opens the keyless lookup', () => {
    const g = applyGoogle(place(), gd()).place;
    const out = reduceEnrichment({ places: [g], unresolved: [], enrich: { g1: { details: 'done' } }, countries: {}, cities: {} }, { googleClear: true });
    expect(out.places[0]).not.toHaveProperty('rating');
    expect(out.places[0]).not.toHaveProperty('hours');
    expect(out.enrich.g1).toEqual({});
    expect(out.timingChanged).toEqual(['g1']);
  });
});
