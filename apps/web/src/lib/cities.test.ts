import { describe, expect, it } from 'vitest';
import type { Place } from '@detour/shared';
import { applyCities, cityFromAddress, resolveCitiesLocal } from './cities';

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
