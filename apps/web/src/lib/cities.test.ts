import { describe, expect, it } from 'vitest';
import type { Place } from '@detour/shared';
import { applyCities, cityFromAddress, damerauLevenshtein, resolveCitiesLocal, unifyCityVariants } from './cities';

describe('cityFromAddress', () => {
  it('takes the province after the slash (Turkish style)', () => {
    expect(cityFromAddress('Sample Mah., 1. Test Sk., 16370 Alpha/Beta, Türkiye', 'TR')?.city).toBe('Beta');
    expect(cityFromAddress('Tabiat Parkı, Aşağı, 15500 One/Two/Three, Türkiye', 'TR')?.city).toBe('Three');
  });
  it('takes the postcode city and region (Malaysian style)', () => {
    expect(cityFromAddress('Jalan Test, 50088 Kota Contoh, Wilayah Persekutuan Kota Contoh, Malaysia', 'MY')).toEqual({
      city: 'Kota Contoh',
    });
    expect(cityFromAddress('Test Spring, 31300 Kota Satu, Negeri Dua, Malaysia', 'MY')).toEqual({
      city: 'Kota Satu',
      region: 'Negeri Dua',
    });
  });
  it('ignores plus codes and uses the last locality', () => {
    expect(cityFromAddress('ABCD+E5F, Sampletown, Jordan', 'JO')?.city).toBe('Sampletown');
    expect(cityFromAddress('Rue Test, Exampleville, Tunisia', 'TN')?.city).toBe('Exampleville');
  });
  it('handles Arabic addresses and digits', () => {
    expect(cityFromAddress('شارع الاختبار، ١٢٣٤٥ عمان، الأردن', 'JO')?.city).toBe('عمان');
    expect(cityFromAddress('شارع الاختبار، الدوحة، قطر', 'QA')?.city).toBe('الدوحة');
  });
  it('returns undefined when there is nothing to derive', () => {
    expect(cityFromAddress(undefined)).toBeUndefined();
    expect(cityFromAddress('Only Name', 'TR')).toBeUndefined();
    expect(cityFromAddress('Türkiye', 'TR')).toBeUndefined();
  });
});

const mk = (id: string, lat: number, lng: number, address?: string): Place => ({
  id,
  name: id,
  address,
  countryCode: 'XX',
  coords: { lat, lng },
  coordsSource: 'export',
  mapsUrl: '',
  category: 'other',
  categorySource: 'guess',
  mustSee: false,
  source: 'import',
});

describe('resolveCitiesLocal', () => {
  it('attaches address-less places to a nearby known city', () => {
    const r = resolveCitiesLocal([mk('a', 10, 10, 'Road, 12345 Metro, Xland'), mk('b', 10.01, 10.01)]);
    expect(r.get('b')?.city).toBe('Metro');
  });
  it('clusters far-away address-less places into numbered areas', () => {
    const r = resolveCitiesLocal([mk('a', 0, 0), mk('b', 0.01, 0), mk('c', 5, 5)]);
    expect(r.get('a')?.city).toBe(r.get('b')?.city);
    expect(r.get('a')?.city).not.toBe(r.get('c')?.city);
    expect(r.get('c')?.city).toMatch(/Area \d/);
  });
  it('labels a cluster by a common token when members share one', () => {
    const r = resolveCitiesLocal([mk('a', 0, 0, 'Shared Harbour'), mk('b', 0.01, 0, 'Harbour')]);
    expect(r.get('a')?.city).toBe('Harbour');
  });
  it('applyCities writes city/region without mutating', () => {
    const p = mk('a', 0, 0);
    const out = applyCities([p], new Map([['a', { city: 'Z', region: 'R' }]]));
    expect(out[0]).toMatchObject({ city: 'Z', region: 'R' });
    expect(p.city).toBeUndefined();
  });
});

describe('unifyCityVariants', () => {
  const at = (id: string, city: string, lat: number, lng: number, cc = 'XX'): Place => ({ ...mk(id, lat, lng), city, countryCode: cc });
  const cities = (ps: Place[]) => unifyCityVariants(ps).map((p) => p.city);

  it('damerau-levenshtein counts transpositions as one edit', () => {
    expect(damerauLevenshtein('abcd', 'abdc')).toBe(1);
    expect(damerauLevenshtein('kitten', 'sitting')).toBe(3);
  });
  it('merges spellings that differ by case, diacritics, punctuation or spacing; keeps the more frequent', () => {
    const ps = [
      at('a', 'Sampleköy Merkez', 40, 30),
      at('b', 'Sampleköy Merkez', 40.01, 30),
      at('c', 'SAMPLEKOY  MERKEZ', 40.02, 30.01),
      at('d', 'Sample-Koy Merkez', 40.0, 30.02),
    ];
    expect(cities(ps)).toEqual(['Sampleköy Merkez', 'Sampleköy Merkez', 'Sampleköy Merkez', 'Sampleköy Merkez']);
  });
  it('merges a one-letter spelling variant of a long name close by', () => {
    const ps = [at('a', 'Exampleville', 10, 10), at('b', 'Exampleville', 10.01, 10), at('c', 'Exampelville', 10.02, 10), at('d', 'Exampleviile', 10, 10.03)];
    expect(cities(ps)).toEqual(['Exampleville', 'Exampleville', 'Exampleville', 'Exampleville']);
  });
  it('does not merge different short or different nearby towns', () => {
    const ps = [at('a', 'Bursa', 40, 30), at('b', 'Bursar', 40.01, 30), at('c', 'Alanya', 40.02, 30), at('d', 'Alanja', 40.03, 30)];
    expect(unifyCityVariants(ps)).toBe(ps);
    const long = [at('a', 'Northfield Heights', 40, 30), at('b', 'Southfield Heights', 40.01, 30)];
    expect(unifyCityVariants(long)).toBe(long);
  });
  it('does not merge the same spelling far apart or in another country', () => {
    const far = [at('a', 'Exampleville', 10, 10), at('b', 'Exampelville', 11, 10)]; // ~111 km
    expect(unifyCityVariants(far)).toBe(far);
    const other = [at('a', 'Exampleville', 10, 10, 'AA'), at('b', 'Exampelville', 10.01, 10, 'BB')];
    expect(unifyCityVariants(other)).toBe(other);
  });
  it('leaves placeholders alone', () => {
    const ps = [at('a', 'Area 1', 10, 10), at('b', 'Area 2', 10.01, 10)];
    expect(unifyCityVariants(ps)).toBe(ps);
  });
});
