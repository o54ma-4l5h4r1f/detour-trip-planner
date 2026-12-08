import { describe, expect, it } from 'vitest';
import type { Place } from '@detour/shared';
import { countryAt, pointInPolygon, pointInRing, prepareWorld, resolveCountries, type WorldCollection } from './geo';

const square = (x0: number, y0: number, x1: number, y1: number): number[][] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
  [x0, y0],
];

const world: WorldCollection = {
  type: 'FeatureCollection',
  features: [
    // Aland: square with a hole
    { type: 'Feature', properties: { code: 'AA' }, geometry: { type: 'Polygon', coordinates: [square(0, 0, 10, 10), square(4, 4, 6, 6)] } },
    // Bland: two separate islands
    {
      type: 'Feature',
      properties: { code: 'BB' },
      geometry: { type: 'MultiPolygon', coordinates: [[square(20, 0, 22, 2)], [square(30, 0, 32, 2)]] },
    },
    // Cland: fills the hole of Aland
    { type: 'Feature', properties: { code: 'CC' }, geometry: { type: 'Polygon', coordinates: [square(4, 4, 6, 6)] } },
  ],
};
const prepared = prepareWorld(world);

describe('point in polygon', () => {
  it('ray casts a ring', () => {
    expect(pointInRing(5, 5, square(0, 0, 10, 10))).toBe(true);
    expect(pointInRing(11, 5, square(0, 0, 10, 10))).toBe(false);
  });
  it('respects holes', () => {
    const poly = [square(0, 0, 10, 10), square(4, 4, 6, 6)];
    expect(pointInPolygon(2, 2, poly)).toBe(true);
    expect(pointInPolygon(5, 5, poly)).toBe(false);
  });
});

describe('countryAt', () => {
  it('finds a country, including MultiPolygon parts and hole contents', () => {
    expect(countryAt({ lat: 2, lng: 2 }, prepared)).toBe('AA');
    expect(countryAt({ lat: 1, lng: 31 }, prepared)).toBe('BB');
    expect(countryAt({ lat: 5, lng: 5 }, prepared)).toBe('CC');
  });
  it('falls back to the nearest country within 0.25 degrees', () => {
    expect(countryAt({ lat: 1, lng: 10.1 }, prepared)).toBe('AA');
    expect(countryAt({ lat: 1, lng: 22.2 }, prepared)).toBe('BB');
    expect(countryAt({ lat: 1, lng: 25 }, prepared)).toBeUndefined();
  });
});

describe('resolveCountries', () => {
  const base = { mapsUrl: '', category: 'other', categorySource: 'guess', mustSee: false, source: 'import', coordsSource: 'export' } as const;
  it('fills only missing codes and skips places without coordinates', () => {
    const places: Place[] = [
      { ...base, id: '1', name: 'A', coords: { lat: 2, lng: 2 } },
      { ...base, id: '2', name: 'B', coords: { lat: 2, lng: 2 }, countryCode: 'ZZ' },
      { ...base, id: '3', name: 'C', coords: null },
    ];
    const out = resolveCountries(places, prepared);
    expect(out.map((p) => p.countryCode)).toEqual(['AA', 'ZZ', undefined]);
  });
});
