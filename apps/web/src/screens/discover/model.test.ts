import { MockPlacesProvider } from '@detour/providers';
import { describe, expect, it } from 'vitest';
import { DEFAULT_FILTERS, normalizeFilters, type DiscoverFilters } from './filters';
import {
  annotate,
  samePlace,
  applyFilters,
  cleanCandidates,
  effectiveSort,
  hoursTable,
  hoursTag,
  isJunk,
  placeFromCandidate,
  popularityBand,
  radiusBucket,
  sortOptions,
  stayContext,
  weekdayOf,
} from './model';
import { at, CENTER, det, FULL_CAPS, hours, OSM_CAPS, saved } from './testkit';

const f = (o: Partial<DiscoverFilters> = {}): DiscoverFilters => ({ ...DEFAULT_FILTERS, dist: 12, ...o });
const rowsOf = (list: ReturnType<typeof det>[], sv = [] as ReturnType<typeof saved>[]) => annotate(cleanCandidates(list), sv, CENTER);
const names = (r: { d: { name: string } }[]) => r.map((x) => x.d.name);

describe('radius bucketing', () => {
  it('picks the smallest bucket covering the slider', () => {
    expect([0.5, 1.5, 2, 2.5, 5, 5.5, 10, 12].map(radiusBucket)).toEqual([2, 2, 2, 5, 5, 10, 10, 10]);
  });
});

describe('junk filter and dedupe', () => {
  it('drops unnamed, coordinate-less and low-popularity uncategorised results', () => {
    expect(isJunk(det({ name: '' }))).toBe(true);
    expect(isJunk(det({ name: '  ' }))).toBe(true);
    expect(isJunk(det({ name: 'Old Oak', category: 'other', popularity: 5 }))).toBe(true);
    expect(isJunk(det({ name: 'Odd Shrine', category: 'other', popularity: 20 }))).toBe(false);
    expect(isJunk(det({ name: 'Tiny Cafe', category: 'cafe', popularity: 0 }))).toBe(false);
    expect(isJunk(det({ name: 'Nowhere', coords: null }))).toBe(true);
  });
  it('lists an id once', () => {
    const a = det({ name: 'Alpha Hall', placeId: 'osm:node/9' });
    expect(cleanCandidates([a, { ...a }, det({ name: '' })])).toHaveLength(1);
  });
  it('marks results that are already saved: same id, or same name within 80 m', () => {
    const list = [
      det({ name: 'Blue Mosque Test', placeId: 'osm:way/1', coords: at(0.5) }),
      det({ name: 'Harbour Cafe', coords: at(0.3) }),
      det({ name: 'Harbour Cafe', coords: at(0.9) }),
      det({ name: 'Plain Park', placeId: 'osm:node/77' }),
    ];
    const sv = [
      saved({ id: 'cid:1', name: 'Blue Mosque Test', coords: at(0.5 + 0.05) }), // 50 m
      saved({ id: 'cid:2', name: 'harbour cafe', coords: at(0.3 + 0.2) }), // 200 m: not the same place
      saved({ id: 'osm:node/77', name: 'Other Name', source: 'discover' }),
    ];
    const rows = annotate(cleanCandidates(list), sv, CENTER);
    expect(rows.map((r) => r.saved?.id ?? null)).toEqual(['cid:1', null, null, 'osm:node/77']);
  });
});

describe('samePlace', () => {
  const base = { lat: 41, lng: 29 };
  const off = (m: number) => ({ lat: base.lat + m / 111_195, lng: base.lng });
  it.each([
    ['Hagia Sophia Grand Mosque', 'Hagia Sophia', 41],
    ['Çiçek Test Lokantası', 'Cicek Test Lokantasi', 60],
    ['The Harbour Cafe', 'harbour cafe', 70],
    ['Sample Museum of Art', 'Sample Museum', 30],
    ['Sample Tower', 'Sample Tower (Observation Deck)', 10],
  ])('merges %s / %s at %i m', (a, b, m) => expect(samePlace(a, base, b, off(m))).toBe(true));
  it.each([
    ['Cafe Aroma', 'Cafe Luna', 30],
    ['Cafe Aroma', 'Cafe Luna', 10],
    ['Blue Mosque', 'Red Mosque', 20],
    ['Sample Museum', 'Sample Museum', 120],
    ['Hagia Sophia Grand Mosque', 'Hagia Sophia', 200],
    ['Bakery Aroma', 'Bakery Luna', 15],
    ['Mosque', 'Blue Mosque', 40],
  ])('keeps %s / %s at %i m apart', (a, b, m) => expect(samePlace(a, base, b, off(m))).toBe(false));
  it('annotates the live example as already saved', () => {
    const rows = annotate(
      cleanCandidates([det({ name: 'Hagia Sophia', coords: at(0.5) }), det({ name: 'Corner Cafe', coords: at(0.53) })]),
      [saved({ id: 'cid:9', name: 'Hagia Sophia Grand Mosque', coords: at(0.5 + 0.041) }), saved({ id: 'cid:8', name: 'Quiet Cafe', coords: at(0.5 + 0.0) })],
      CENTER,
    );
    expect(rows.map((r) => r.saved?.id ?? null)).toEqual(['cid:9', null]);
  });
});

describe('filters and sort: provider without ratings', () => {
  const list = [
    det({ name: 'Grand Tower', category: 'viewpoint', popularity: 70, coords: at(3), indoor: false }),
    det({ name: 'Corner Cafe', category: 'cafe', popularity: 10, coords: at(0.4), indoor: true, hours: hours(480, 23 * 60) }),
    det({ name: 'Quiet Museum', category: 'culture', popularity: 45, coords: at(1.5), indoor: true, hours: hours(540, 1020) }),
    det({ name: 'Zeta Garden', category: 'nature', popularity: 25, coords: at(8) }),
  ];
  const run = (o: Partial<DiscoverFilters>, sv: ReturnType<typeof saved>[] = []) =>
    names(applyFilters(rowsOf(list, sv), f(o), { caps: OSM_CAPS, center: CENTER, scope: sv }));

  it('best match mixes popularity and distance', () => {
    // popularity minus 4 per km: 58, 39, 8.4, -7
    expect(run({})).toEqual(['Grand Tower', 'Quiet Museum', 'Corner Cafe', 'Zeta Garden']);
  });
  it('popularity at least', () => {
    expect(run({ minPop: 40, sort: 'popularity' })).toEqual(['Grand Tower', 'Quiet Museum']);
  });
  it('rating filters are ignored without ratings', () => {
    expect(run({ minR: 4.9, minN: 5000 })).toHaveLength(4);
  });
  it('type, distance, indoor, known late hours, search', () => {
    expect(run({ types: { cafe: true, nature: true }, sort: 'name' })).toEqual(['Corner Cafe', 'Zeta Garden']);
    expect(run({ dist: 2, sort: 'near' })).toEqual(['Corner Cafe', 'Quiet Museum']);
    expect(run({ indoor: true, sort: 'name' })).toEqual(['Corner Cafe', 'Quiet Museum']);
    expect(run({ late: true })).toEqual(['Corner Cafe']);
    expect(run({ q: 'MUSEUM' })).toEqual(['Quiet Museum']);
    expect(run({ q: 'café' })).toEqual(['Corner Cafe']); // matches the type label, diacritics folded
  });
  it('sorts: A-Z, nearest, popularity; an unsupported stored sort becomes best match', () => {
    expect(run({ sort: 'name' })).toEqual(['Corner Cafe', 'Grand Tower', 'Quiet Museum', 'Zeta Garden']);
    expect(run({ sort: 'near' })[0]).toBe('Corner Cafe');
    expect(run({ sort: 'popularity' })[0]).toBe('Grand Tower');
    expect(effectiveSort(OSM_CAPS, 'rating')).toBe('best');
    expect(sortOptions(OSM_CAPS).map(([k]) => k)).toEqual(['best', 'popularity', 'near', 'name']);
  });
  it('hide added removes saved matches; near keeps places within a 10 minute walk of a saved place', () => {
    const sv = [saved({ id: 'osm:node/x', name: 'Quiet Museum', coords: at(1.5), source: 'discover' }), saved({ id: 'cid:9', name: 'Far Home', coords: at(7.9) })];
    expect(run({ hideAdded: true }, sv)).not.toContain('Quiet Museum');
    const near = run({ near: true }, sv);
    expect(near).toContain('Zeta Garden'); // 100 m from the saved Far Home
    expect(near).not.toContain('Grand Tower');
  });
  it('the distance filter is exact', () => {
    expect(run({ dist: 0.5 })).toEqual(['Corner Cafe']);
  });
});

describe('filters and sort: provider with ratings and prices', () => {
  const list = [
    det({ name: 'Alpha Bistro', category: 'food', rating: 4.6, ratingCount: 900, priceLevel: 2, coords: at(1) }),
    det({ name: 'Beta Diner', category: 'food', rating: 4.1, ratingCount: 3000, priceLevel: 1, coords: at(0.5) }),
    det({ name: 'Gamma Grill', category: 'food', rating: 3.6, ratingCount: 50, priceLevel: 3, coords: at(2) }),
    det({ name: 'Delta Park', category: 'nature', rating: 4.8, ratingCount: 120, priceLevel: null, coords: at(2.5) }),
  ];
  const run = (o: Partial<DiscoverFilters>) => names(applyFilters(rowsOf(list), f(o), { caps: FULL_CAPS, center: CENTER, scope: [] }));
  it('rating, number of ratings and price', () => {
    expect(run({ minR: 4 }).sort()).toEqual(['Alpha Bistro', 'Beta Diner', 'Delta Park']);
    expect(run({ minR: 4, minN: 500 }).sort()).toEqual(['Alpha Bistro', 'Beta Diner']);
    expect(run({ minR: 3, price: { '1': true } }).sort()).toEqual(['Beta Diner', 'Delta Park']); // unknown price passes
    expect(run({ minR: 3, price: { '2': true, '3': true } }).sort()).toEqual(['Alpha Bistro', 'Delta Park', 'Gamma Grill']);
  });
  it('popularity is ignored, rating sorts work', () => {
    expect(run({ minR: 3, minPop: 90 })).toHaveLength(4);
    expect(run({ minR: 3, sort: 'rating' })[0]).toBe('Delta Park');
    expect(run({ minR: 3, sort: 'reviews' })[0]).toBe('Beta Diner');
    expect(effectiveSort(FULL_CAPS, 'popularity')).toBe('best');
    expect(sortOptions(FULL_CAPS).map(([k]) => k)).toEqual(['best', 'rating', 'reviews', 'near']);
  });
  it('works on the mock provider output', async () => {
    const mock = new MockPlacesProvider();
    const raw = await mock.nearby({ lat: CENTER.lat, lng: CENTER.lng, radiusM: 5000 });
    const rows = annotate(cleanCandidates(raw), [], CENTER);
    const out = applyFilters(rows, f({ minR: 4 }), { caps: mock.capabilities, center: CENTER, scope: [] });
    expect(out.length).toBeGreaterThan(0);
    expect(out.every((r) => (r.d.rating ?? 0) >= 4)).toBe(true);
  });
});

describe('popularity bands', () => {
  it('words, not numbers', () => {
    expect([0, 19, 20, 39, 40, 59, 60, 100].map(popularityBand)).toEqual([null, null, 'Notable', 'Notable', 'Well known', 'Well known', 'Landmark', 'Landmark']);
  });
});

describe('place from a candidate', () => {
  const d = det({
    name: 'Harbour Lookout',
    placeId: 'osm:way/42',
    category: 'viewpoint',
    address: '1 Quay Road',
    hours: hours(0, 1440),
    visitMinutes: 30,
    photos: ['https://commons.wikimedia.org/wiki/Special:FilePath/X.jpg?width=800'],
    coords: at(1),
  });
  it('is a discover place with provider category and the stay city and country', () => {
    const p = placeFromCandidate(d, { city: 'Teststadt', countryCode: 'TR' });
    expect(p).toMatchObject({
      id: 'osm:way/42',
      name: 'Harbour Lookout',
      source: 'discover',
      category: 'viewpoint',
      categorySource: 'provider',
      city: 'Teststadt',
      countryCode: 'TR',
      visitMinutes: 30,
      mustSee: false,
      coordsSource: 'lookup',
      address: '1 Quay Road',
    });
    expect(p.coords).toEqual(d.coords);
    expect(p.photos).toEqual(d.photos);
    expect(p.hours).toBe(d.hours);
    expect(p.rating).toBeUndefined();
  });
  it('prefers the provider country; copies ratings only when it has them', () => {
    const p = placeFromCandidate({ ...d, countryCode: 'GR', rating: 4.5, ratingCount: 10, priceLevel: 2 }, { countryCode: 'TR' });
    expect(p).toMatchObject({ countryCode: 'GR', rating: 4.5, ratingCount: 10, priceLevel: 2 });
  });
  it('stay context: the stay place, else the nearest saved place', () => {
    const places = [saved({ id: 'a', name: 'A', city: 'Alpha', countryCode: 'TR', coords: at(0) }), saved({ id: 'b', name: 'B', city: 'Beta', countryCode: 'GR', coords: at(30) })];
    expect(stayContext({ id: 's', coords: at(29), placeId: 'a' }, places)).toEqual({ city: 'Alpha', countryCode: 'TR' });
    expect(stayContext({ id: 's', coords: at(29) }, places)).toEqual({ city: 'Beta', countryCode: 'GR' });
    expect(stayContext({ id: 's', coords: at(0) }, [])).toEqual({});
  });
});

describe('hours', () => {
  it('tags', () => {
    expect(hoursTag(null, 1)).toBe('Hours unknown');
    expect(hoursTag(hours(540, 1020), 1)).toBe('Open 09:00–17:00');
    expect(hoursTag(hours(0, 1440), 3)).toBe('Always open');
    expect(hoursTag(hours(600, 1560), 3)).toBe('Open 10:00–02:00');
    const h = hours(540, 1020);
    h[0] = [];
    expect(hoursTag(h, 0)).toBe('Closed');
    expect(hoursTag(h, 1)).toBe('Open 09:00–17:00');
    h[2] = [{ open: 540, close: 720 }, { open: 840, close: 1080 }];
    expect(hoursTag(h, 2)).toBe('Open 09:00–12:00, 14:00–18:00');
  });
  it('weekday of the trip start, else today', () => {
    expect(weekdayOf('2027-03-12')).toBe(5); // Friday
    expect(weekdayOf(undefined, new Date(2026, 11, 8))).toBe(2); // Tuesday
  });
  it('table starts on Monday', () => {
    const t = hoursTable(hours(540, 1020));
    expect(t[0]).toMatchObject({ day: 'Monday', text: '09:00–17:00' });
    expect(t[6]?.day).toBe('Sunday');
  });
});

describe('stored filters', () => {
  it('normalises junk', () => {
    expect(normalizeFilters(null)).toEqual(DEFAULT_FILTERS);
    const n = normalizeFilters({ dist: 99, minPop: -3, sort: 'weird', types: { cafe: true, stay: true, nope: true }, q: 5, late: 'yes' });
    expect(n).toMatchObject({ dist: 12, minPop: 0, sort: 'best', q: '', late: false, types: { cafe: true } });
  });
});
