import { describe, expect, it, vi } from 'vitest';
import { MemoryCache, ProviderError } from '../core';
import type { CompositePlacesProvider } from './composite';
import { GooglePlacesProvider, type GPlace } from './google';
import { GOOGLE_CAPABILITIES, GoogleRatingsOverlay, mergeNearby } from './googleOverlay';
import type { NearbyQuery, PlaceDetails, PlaceRef } from './types';
import { OSM_CAPABILITIES } from '../osm/OsmPlacesProvider';

const TOKEN = 'ya29.OVERLAY_FAKE_TOKEN_0123456789';
const json = (b: unknown, status = 200): Response => new Response(JSON.stringify(b), { status });

const keyless = (o: Partial<PlaceDetails> & { name: string }): PlaceDetails => ({
  placeId: 'wd:Q1', address: '', coords: { lat: 48.2103, lng: 16.3657 }, category: 'cafe', providerTypes: [],
  rating: null, ratingCount: null, priceLevel: null, hours: null, visitMinutes: 40, photos: ['https://commons.example.test/a.jpg'],
  indoor: true, mapsUrl: 'https://example.test/m', resolved: true, source: 'wikidata', popularity: 55, wikipedia: 'en:Cafe Central', wikidata: 'Q1', ...o,
});
const gcafe: GPlace = {
  id: 'ChIJcafeCentral1', displayName: { text: 'Café Central' }, location: { latitude: 48.2104, longitude: 16.3658 },
  primaryType: 'cafe', types: ['cafe'], rating: 4.4, userRatingCount: 21000, priceLevel: 'PRICE_LEVEL_MODERATE',
  photos: [{ name: 'places/ChIJcafeCentral1/photos/AbCd_1' }],
};

function fakeBase() {
  const nearbyImpl = async (_q: NearbyQuery): Promise<PlaceDetails[]> => [keyless({ name: 'Cafe Central' }), keyless({ name: 'Local Bakery', placeId: 'osm:node/2', coords: { lat: 48.215, lng: 16.37 }, wikipedia: undefined, wikidata: undefined })];
  const base = {
    nearby: vi.fn(nearbyImpl),
    nearbyStream: vi.fn(async (q: NearbyQuery) => ({ items: await nearbyImpl(q), statuses: {} })),
    detailsBatch: vi.fn(async (refs: readonly PlaceRef[]) => refs.map((r) => keyless({ name: r.name ?? 'x', source: 'osm', placeId: 'osm:node/9' }))),
    photoUrl: vi.fn((r: string) => r),
    photo: vi.fn(),
    photosFor: vi.fn(),
  };
  return base;
}
const asBase = (b: unknown) => b as CompositePlacesProvider;
const google = (fetchImpl: (url: string) => Response, getToken: () => Promise<string | null> = async () => TOKEN) =>
  new GooglePlacesProvider({ auth: { kind: 'oauth', getToken, projectId: 'demo-project' }, fetch: (async (u: string) => fetchImpl(String(u))) as unknown as typeof fetch, cache: new MemoryCache() });

describe('GoogleRatingsOverlay', () => {
  it('without Google it is the composite', async () => {
    const base = fakeBase();
    const o = new GoogleRatingsOverlay(asBase(base));
    expect(o.capabilities).toEqual(OSM_CAPABILITIES);
    const q = { lat: 48.2, lng: 16.37, radiusM: 1000, minRating: 4 };
    expect((await o.nearby(q)).length).toBe(2);
    expect(base.nearby).toHaveBeenCalledWith(q);
    await o.detailsBatch([{ name: 'A' }]);
    expect(base.detailsBatch).toHaveBeenCalledTimes(1);
  });

  it('nearby merges: Google wins rating/price/photos, keyless keeps wiki links and popularity; filters apply after merge', async () => {
    const base = fakeBase();
    const o = new GoogleRatingsOverlay(asBase(base), google(() => json({ places: [gcafe] })));
    expect(o.capabilities).toEqual(GOOGLE_CAPABILITIES);
    const out = await o.nearby({ lat: 48.2, lng: 16.37, radiusM: 2000, minRating: 4 });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ placeId: 'ChIJcafeCentral1', source: 'google', rating: 4.4, priceLevel: 2, wikipedia: 'en:Cafe Central', wikidata: 'Q1', popularity: 55 });
    expect(out[0]!.photos).toEqual(['places/ChIJcafeCentral1/photos/AbCd_1']);
    // rating-type filters are not pushed down to the keyless sources
    expect(base.nearby.mock.calls[0]![0]).not.toHaveProperty('minRating');
    const all = await o.nearby({ lat: 48.2, lng: 16.37, radiusM: 2000 });
    expect(all.map((p) => p.name).sort()).toEqual(['Café Central', 'Local Bakery']);
  });

  it('nearby falls back to keyless when Google fails; auth failure disables Google', async () => {
    const o = new GoogleRatingsOverlay(asBase(fakeBase()), google(() => json({ error: { status: 'PERMISSION_DENIED', message: 'API disabled' } }, 403)));
    const out = await o.nearby({ lat: 48.2, lng: 16.37, radiusM: 2000 });
    expect(out).toHaveLength(2);
    expect(o.lastGoogleError).toMatchObject({ code: 'google_forbidden' });
    expect(o.googleActive).toBe(false);
    expect(o.capabilities).toEqual(OSM_CAPABILITIES);
  });

  it('details: Google first, OSM for refs Google could not match, whole OSM path when Google errors', async () => {
    const base = fakeBase();
    const o = new GoogleRatingsOverlay(asBase(base), google(() => json({ places: [gcafe] })));
    const out = await o.detailsBatch([{ name: 'Café Central', lat: 48.2103, lng: 16.3657 }, { name: 'Zzz Unknown Shop', lat: 48.2103, lng: 16.3657 }]);
    expect(out.map((p) => p?.source)).toEqual(['google', 'osm']);
    expect(base.detailsBatch).toHaveBeenCalledTimes(1);
    expect((base.detailsBatch.mock.calls[0]![0] as PlaceRef[]).map((r) => r.name)).toEqual(['Zzz Unknown Shop']);

    const base2 = fakeBase();
    const o2 = new GoogleRatingsOverlay(asBase(base2), google(() => json({}, 429)));
    const out2 = await o2.detailsBatch([{ name: 'Café Central', lat: 48.2103, lng: 16.3657 }]);
    expect(out2[0]?.source).toBe('osm');
    expect(o2.lastGoogleError).toBeInstanceOf(ProviderError);
    expect(o2.lastGoogleError?.code).toBe('quota_exhausted');
  });

  it('resolvePhoto: Google names via provider, URLs pass through; no token in errors', async () => {
    const o = new GoogleRatingsOverlay(asBase(fakeBase()), google((u) => (u.includes('/media') ? json({ photoUri: 'https://lh3.googleusercontent.com/x=s400' }) : json({}))));
    expect((await o.resolvePhoto('places/ChIJabcdef/photos/zz1', 400))?.url).toBe('https://lh3.googleusercontent.com/x=s400');
    expect(await o.resolvePhoto('https://commons.example.test/a.jpg', 400)).toEqual({ url: 'https://commons.example.test/a.jpg', credits: [] });
    const bad = new GoogleRatingsOverlay(asBase(fakeBase()), google(() => json({ error: { message: `nope ${TOKEN}` } }, 401)));
    await bad.detailsBatch([{ name: 'Café Central', lat: 48.2103, lng: 16.3657 }]);
    expect(bad.lastGoogleError?.message).not.toContain('ya29');
  });

  it('mergeNearby keeps distinct places apart', () => {
    const g = [{ ...keyless({ name: 'Café Central', placeId: 'ChIJa', source: 'google', photos: [] }) }];
    const far = keyless({ name: 'Café Central', coords: { lat: 48.25, lng: 16.4 } });
    expect(mergeNearby([far], g)).toHaveLength(2);
  });
});
