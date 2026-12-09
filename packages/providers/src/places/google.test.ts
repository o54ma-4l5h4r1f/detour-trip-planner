import { describe, expect, it, vi } from 'vitest';
import { GooglePlacesProvider, decodePhotoRef, parseGooglePlace, parseHours, typesToCategory } from './google';
import { MemoryCache } from '../core';

describe('typesToCategory', () => {
  const cases: [string[], string][] = [
    [['restaurant', 'food', 'point_of_interest', 'establishment'], 'food'],
    [['italian_restaurant', 'food'], 'food'],
    [['cafe', 'food', 'store'], 'cafe'],
    [['bakery', 'food', 'store'], 'cafe'],
    [['tourist_attraction', 'museum', 'point_of_interest'], 'culture'],
    [['church', 'place_of_worship'], 'culture'],
    [['park', 'tourist_attraction'], 'nature'],
    [['beach', 'tourist_attraction'], 'water'],
    [['observation_deck'], 'viewpoint'],
    [['shopping_mall', 'store'], 'shopping'],
    [['aquarium', 'tourist_attraction'], 'activity'],
    [['train_station', 'transit_station'], 'transport'],
    [['hotel', 'lodging'], 'stay'],
    [['lodging'], 'stay'],
    [['food', 'point_of_interest'], 'food'],
    [['store'], 'shopping'],
    [['tourist_attraction'], 'other'],
    [['point_of_interest', 'establishment'], 'other'],
    [[], 'other'],
  ];
  it.each(cases)('%j -> %s', (types, cat) => expect(typesToCategory(types)).toBe(cat));
});

const sample = {
  id: 'ChIJabc123',
  displayName: { text: 'Cafe Central' },
  formattedAddress: 'Herrengasse 14, Vienna',
  location: { latitude: 48.2, longitude: 16.36 },
  primaryType: 'cafe',
  types: ['cafe', 'food', 'point_of_interest'],
  rating: 4.5,
  userRatingCount: 21000,
  priceLevel: 'PRICE_LEVEL_MODERATE',
  regularOpeningHours: {
    periods: [
      { open: { day: 1, hour: 8, minute: 0 }, close: { day: 1, hour: 22, minute: 0 } },
      { open: { day: 5, hour: 18, minute: 0 }, close: { day: 6, hour: 2, minute: 30 } },
    ],
  },
  photos: [{ name: 'places/ChIJabc123/photos/AUy1_x-Z' }],
  googleMapsUri: 'https://maps.google.com/?cid=123',
};

describe('google parsing', () => {
  it('parses a place', () => {
    const p = parseGooglePlace(sample)!;
    expect(p).toMatchObject({
      placeId: 'ChIJabc123',
      name: 'Cafe Central',
      coords: { lat: 48.2, lng: 16.36 },
      category: 'cafe',
      rating: 4.5,
      ratingCount: 21000,
      priceLevel: 2,
      indoor: true,
      visitMinutes: 40,
      resolved: true,
      mapsUrl: 'https://maps.google.com/?cid=123',
    });
    expect(p.mock).toBeUndefined();
    expect(p.hours![1]).toEqual([{ open: 480, close: 1320 }]);
    expect(p.hours![5]).toEqual([{ open: 1080, close: 1440 + 150 }]); // past midnight
    expect(p.hours![0]).toEqual([]);
    expect(p.photos[0]).toBe('places/ChIJabc123/photos/AUy1_x-Z');
    expect(decodePhotoRef(p.photos[0]!)).toBe('places/ChIJabc123/photos/AUy1_x-Z');
  });
  it('handles missing data', () => {
    expect(parseGooglePlace({})).toBeNull();
    const p = parseGooglePlace({ id: 'x', displayName: { text: 'N' } })!;
    expect(p).toMatchObject({ coords: null, rating: null, priceLevel: null, hours: null, category: 'other', resolved: false });
  });
  it('parses always-open hours', () => {
    const h = parseHours({ periods: [{ open: { day: 0, hour: 0, minute: 0 } }] })!;
    expect(h.every((d) => d.length === 1 && d[0]!.open === 0 && d[0]!.close === 1440)).toBe(true);
    expect(parseHours({})).toBeNull();
  });
  it('rejects forged photo refs', () => {
    expect(decodePhotoRef(btoa('../../etc'))).toBeNull();
  });
});

describe('GooglePlacesProvider (mocked fetch only)', () => {
  it('uses field mask + header key, caches per placeId, enforces daily cap', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(sample)));
    {
      const g = new GooglePlacesProvider({ apiKey: 'SECRET', dailyCap: 2, cache: new MemoryCache(), fetch: fetchMock as unknown as typeof fetch });
      expect((await g.details({ placeId: 'ChIJabc123' }))!.name).toBe('Cafe Central');
      const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).not.toContain('SECRET');
      const h = init.headers as Record<string, string>;
      expect(h['X-Goog-Api-Key']).toBe('SECRET');
      expect(h['X-Goog-FieldMask']).toContain('regularOpeningHours');
      await g.details({ placeId: 'ChIJabc123' });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await g.details({ placeId: 'ChIJother1' });
      await expect(g.details({ placeId: 'ChIJthird1' })).rejects.toMatchObject({ status: 429, code: 'quota_exhausted' });
    }
  });
});
