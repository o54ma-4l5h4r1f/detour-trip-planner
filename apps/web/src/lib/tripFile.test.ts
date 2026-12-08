import { describe, expect, it } from 'vitest';
import type { Place } from '@detour/shared';
import { defaultSettings } from '../engine';
import { exportTrip, importTrip, looksLikeTrip, tripFileName, TripFileError, type ExportInput } from './tripFile';

const mk = (id: string, over: Partial<Place> = {}): Place => ({
  id, name: `Place ${id}`, coords: { lat: 40 + id.length * 0.001, lng: 10 }, coordsSource: 'export',
  mapsUrl: 'https://www.google.com/maps?cid=7', cid: '7', category: 'culture', categorySource: 'guess', mustSee: false,
  source: 'import', countryCode: 'AA', city: 'Testville', ...over,
});
const state = (): ExportInput => ({
  places: [
    mk('a', { mustSee: true, hours: [[{ open: 540, close: 1000 }], [], [], [], [], [], []], visitMinutes: 50 }),
    mk('b', { category: 'food', categorySource: 'manual' }),
    mk('c', { hours: null }),
  ],
  unresolved: [mk('u', { coords: null, coordsSource: 'none', cid: undefined, mapsUrl: 'x' })],
  countries: { AA: true }, cities: { 'AA|Testville': true }, cats: { food: true },
  stays: [{ id: 'stay-1', name: 'Home', coords: { lat: 40, lng: 10 }, fromNight: 0 }],
  settings: defaultSettings(new Date('2030-01-01'), 'en-US'),
  assignments: [{ placeIds: ['a', 'b'], locked: true }, { placeIds: [], locked: false }],
  leftover: ['c'], dwellOverrides: { a: 90 }, enrich: { a: { details: 'done' }, b: { details: 'pending', city: 'none' } },
  stayCandidates: [], manualEdits: true, importStats: null,
});

describe('trip file', () => {
  it('round-trips everything needed to restore the session', () => {
    const file = exportTrip(state(), new Date('2030-02-02T00:00:00Z'));
    expect(file).toMatchObject({ version: 1, app: 'detour', exportedAt: '2030-02-02T00:00:00.000Z', mustSee: ['a'], categoryOverrides: { b: 'food' } });
    expect(file.enrich.b).toEqual({ city: 'none' }); // pending is transient
    const back = importTrip(JSON.parse(JSON.stringify(file)));
    const s = state();
    expect(back.places.map((p) => [p.id, p.mustSee, p.category, p.categorySource, p.hours, p.visitMinutes])).toEqual(
      s.places.map((p) => [p.id, p.mustSee, p.category, p.categorySource, p.hours, p.visitMinutes]),
    );
    expect(back.unresolved.map((p) => p.id)).toEqual(['u']);
    expect(back).toMatchObject({ assignments: s.assignments, leftover: ['c'], dwellOverrides: { a: 90 }, stays: s.stays, settings: s.settings, manualEdits: true, countries: { AA: true }, cats: { food: true } });
    expect(importTrip(JSON.stringify(file)).places).toHaveLength(3);
  });

  it('file name: detour-<city>-<start date>.json', () => {
    const s = { ...state(), places: state().places.map((p) => ({ ...p, city: 'İstanbul Çiçek' })) };
    s.settings = { ...s.settings, startDate: '2030-05-06' };
    expect(tripFileName(s)).toBe('detour-istanbul-cicek-2030-05-06.json');
    expect(tripFileName({ ...s, places: s.places.map((p) => ({ ...p, city: 'عمان' })) })).toBe('detour-trip-2030-05-06.json');
  });

  it('detects trips vs takeout', () => {
    expect(looksLikeTrip(exportTrip(state()))).toBe(true);
    expect(looksLikeTrip({ type: 'FeatureCollection', features: [] })).toBe(false);
  });
});

const code = (f: () => unknown): string => {
  try {
    f();
  } catch (e) {
    return e instanceof TripFileError ? e.code : `other:${String(e)}`;
  }
  return 'none';
};
const good = (): Record<string, unknown> => JSON.parse(JSON.stringify(exportTrip(state())));
const mutate = (f: (j: Record<string, any>) => void): unknown => {
  const j = good();
  f(j);
  return j;
};

describe('trip file validation', () => {
  it('rejects non-trips, bad JSON and other versions with a typed error', () => {
    expect(code(() => importTrip('{nope'))).toBe('not-json');
    expect(code(() => importTrip({ type: 'FeatureCollection' }))).toBe('not-trip');
    expect(code(() => importTrip(null))).toBe('not-trip');
    expect(code(() => importTrip(mutate((j) => (j.version = 2))))).toBe('version');
    expect(code(() => importTrip(mutate((j) => delete j.version)))).toBe('version');
  });

  const invalid: Array<[string, (j: Record<string, any>) => void]> = [
    ['places not an array', (j) => (j.places = {})],
    ['place without name', (j) => (j.places[0].name = '')],
    ['name too long', (j) => (j.places[0].name = 'x'.repeat(201))],
    ['name wrong type', (j) => (j.places[0].name = 5)],
    ['latitude out of range', (j) => (j.places[0].coords.lat = 91)],
    ['longitude as string', (j) => (j.places[0].coords.lng = '10')],
    ['mapped place without coordinates', (j) => (j.places[0].coords = null)],
    ['unknown category', (j) => (j.places[0].category = 'weapons')],
    ['bad country', (j) => (j.places[0].countryCode = 'usa')],
    ['bad cid', (j) => (j.places[0].cid = '1&x=javascript:')],
    ['hours with 6 days', (j) => (j.places[0].hours = [[], [], [], [], [], []])],
    ['hours out of range', (j) => (j.places[0].hours = [[{ open: -5, close: 20 }], [], [], [], [], [], []])],
    ['visit minutes huge', (j) => (j.places[0].visitMinutes = 99999)],
    ['duplicate ids', (j) => (j.places[1].id = 'a')],
    ['proto id', (j) => (j.places[1].id = '__proto__')],
    ['control chars in id', (j) => (j.places[1].id = 'a\u0000b')],
    ['days zero', (j) => (j.settings.days = 0)],
    ['days huge', (j) => (j.settings.days = 400)],
    ['bad start date', (j) => (j.settings.startDate = '2030-13-45')],
    ['bad currency', (j) => (j.settings.currency = 'usd$')],
    ['bad pace', (j) => (j.settings.pace = 'warp')],
    ['NaN-like budget', (j) => (j.settings.transportBudget = 'a')],
    ['assignment of unknown place', (j) => (j.assignments[0].placeIds = ['zzz'])],
    ['place planned twice', (j) => (j.leftover = ['a'])],
    ['too many days', (j) => (j.assignments = Array.from({ length: 11 }, () => ({ placeIds: [], locked: false })))],
    ['dwell for unknown place', (j) => (j.dwellOverrides = { nope: 30 })],
    ['dwell not a number', (j) => (j.dwellOverrides = { a: '30' })],
    ['must-see unknown', (j) => (j.mustSee = ['ghost'])],
    ['override unknown category', (j) => (j.categoryOverrides = { a: 'nope' })],
    ['stay out of range', (j) => (j.stays[0].coords.lat = 400)],
    ['stay night negative', (j) => (j.stays[0].fromNight = -1)],
    ['first stay not at night 0', (j) => (j.stays[0].fromNight = 1)],
    ['too many stays', (j) => (j.stays = Array.from({ length: 11 }, (_, i) => ({ id: `s${i}`, name: 'x', coords: { lat: 1, lng: 1 }, fromNight: i })))],
    ['selection key junk', (j) => (j.selection.cities = { 'bad key': true })],
    ['selection value junk', (j) => (j.selection.countries = { AA: 'yes' })],
    ['unknown filter type', (j) => (j.selection.cats = { weapons: true })],
    ['too many places', (j) => (j.places = new Array(20_001).fill(j.places[0]))],
  ];
  for (const [name, f] of invalid) it(`rejects: ${name}`, () => expect(code(() => importTrip(mutate(f)))).toBe('invalid'));

  it('hostile content cannot smuggle links: urls are rebuilt, non-http(s) dropped, unknown fields ignored', () => {
    const t = importTrip(
      mutate((j) => {
        Object.assign(j.places[0], {
          mapsUrl: 'javascript:alert(1)', website: 'javascript:alert(2)', photos: ['javascript:alert(3)', 'data:text/html,<script>', 'https://evil.example/x.jpg'],
          name: '<img src=x onerror=alert(1)>', onclick: 'alert(4)', __proto__: { polluted: true },
        });
        j.places[1].website = 'https://ok.example/a';
      }),
    );
    const a = t.places[0]! as Place & { website?: string };
    expect(a.mapsUrl).toBe('https://www.google.com/maps?cid=7');
    expect(a.website).toBeUndefined();
    expect(a.photos).toBeUndefined();
    expect(a.name).toBe('<img src=x onerror=alert(1)>'); // text, never HTML: rendered by React / textContent
    expect(Object.keys(a)).not.toContain('onclick');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect((t.places[1] as Place & { website?: string }).website).toBe('https://ok.example/a');
    for (const p of [...t.places, ...t.unresolved]) expect(p.mapsUrl).toMatch(/^https:\/\/www\.google\.com\/maps/);
  });

  it('keeps non-Latin names intact', () => {
    const t = importTrip(mutate((j) => (j.places[0].name = 'مقهى الاختبار · Çiçek · 東京タワー')));
    expect(t.places[0]?.name).toBe('مقهى الاختبار · Çiçek · 東京タワー');
  });
});
