import { describe, expect, it, vi } from 'vitest';
import { MemoryCache, ProviderError } from '../core';
import { GooglePlacesProvider, LIST_MASK, DETAIL_MASK, NEARBY_TYPES, parseGooglePlace, parseHours, typesToCategory, type GPlace } from './google';
import { pickGoogleMatch } from './googleMatch';

const TOKEN = 'ya29.FAKE_TOKEN_for_tests_0123456789';
const TOKEN2 = 'ya29.SECOND_FAKE_TOKEN_9876543210';
const PROJECT = 'demo-project-123';

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });
type Call = { url: string; method: string; headers: Record<string, string>; body: Record<string, unknown> | null };

function harness(handler: (c: Call, n: number) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const c: Call = {
      url: String(url),
      method: init?.method ?? 'GET',
      headers: { ...(init?.headers as Record<string, string>) },
      body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
    };
    calls.push(c);
    return handler(c, calls.length);
  });
  return { calls, fetch: fetchMock as unknown as typeof fetch };
}

const cafe: GPlace = {
  id: 'ChIJcafeCentral1',
  displayName: { text: 'Café Central' },
  formattedAddress: 'Herrengasse 14, 1010 Wien, Austria',
  location: { latitude: 48.2103, longitude: 16.3657 },
  primaryType: 'cafe',
  types: ['cafe', 'food', 'point_of_interest', 'establishment'],
  rating: 4.4,
  userRatingCount: 21000,
  priceLevel: 'PRICE_LEVEL_MODERATE',
  regularOpeningHours: { periods: [{ open: { day: 1, hour: 8, minute: 0 }, close: { day: 1, hour: 22, minute: 0 } }] },
  photos: [
    { name: 'places/ChIJcafeCentral1/photos/AbCd_1', authorAttributions: [{ displayName: 'Jane Doe', uri: 'https://maps.google.com/maps/contrib/1' }] },
    { name: 'places/ChIJcafeCentral1/photos/EfGh-2' },
  ],
  googleMapsUri: 'https://maps.google.com/?cid=555',
  websiteUri: 'https://example.org/cafe',
};
const wrongPlace: GPlace = {
  id: 'ChIJother99999',
  displayName: { text: 'Red Window Gallery' },
  location: { latitude: 48.2104, longitude: 16.3658 },
  types: ['art_gallery'],
};
const oauthProvider = (h: ReturnType<typeof harness>, extra: Partial<ConstructorParameters<typeof GooglePlacesProvider>[0]> = {}) => {
  const getToken = vi.fn(async () => TOKEN);
  const cache = new MemoryCache();
  const g = new GooglePlacesProvider({ auth: { kind: 'oauth', getToken, projectId: PROJECT }, fetch: h.fetch, cache, ...extra });
  return { g, getToken, cache };
};

describe('auth headers', () => {
  it('oauth: Bearer + X-Goog-User-Project, no key', async () => {
    const h = harness(() => json({ places: [cafe] }));
    const { g } = oauthProvider(h);
    await g.details({ name: 'Café Central', lat: 48.2103, lng: 16.3657 });
    const c = h.calls[0]!;
    expect(c.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(c.headers['X-Goog-User-Project']).toBe(PROJECT);
    expect(c.headers['X-Goog-Api-Key']).toBeUndefined();
    expect(c.url).not.toContain(TOKEN);
    expect(c.url).not.toContain('key=');
  });
  it('key: X-Goog-Api-Key only; legacy { apiKey } shape works', async () => {
    const h = harness(() => json({ places: [cafe] }));
    for (const opts of [{ apiKey: 'FAKEKEY' }, { auth: { kind: 'key' as const, apiKey: 'FAKEKEY' } }]) {
      h.calls.length = 0;
      const g = new GooglePlacesProvider({ ...opts, fetch: h.fetch, cache: new MemoryCache() });
      await g.details({ name: 'Café Central', lat: 48.2103, lng: 16.3657 });
      expect(h.calls[0]!.headers['X-Goog-Api-Key']).toBe('FAKEKEY');
      expect(h.calls[0]!.headers.Authorization).toBeUndefined();
      expect(h.calls[0]!.headers['X-Goog-User-Project']).toBeUndefined();
    }
  });
  it('missing token -> 401 google_auth without a request', async () => {
    const h = harness(() => json({}));
    const g = new GooglePlacesProvider({ auth: { kind: 'oauth', getToken: async () => null, projectId: PROJECT }, fetch: h.fetch });
    await expect(g.details({ placeId: 'ChIJabcdef' })).rejects.toMatchObject({ status: 401, code: 'google_auth' });
    expect(h.calls).toHaveLength(0);
  });
});

describe('error mapping', () => {
  it('401 -> asks getToken again, retries once, then google_auth', async () => {
    const h = harness(() => json({ error: { code: 401, message: `bad ${TOKEN}`, status: 'UNAUTHENTICATED' } }, 401));
    const { g, getToken } = oauthProvider(h);
    const e = await g.details({ placeId: 'ChIJabcdef' }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ProviderError);
    expect(e).toMatchObject({ status: 401, code: 'google_auth' });
    expect(getToken).toHaveBeenCalledTimes(2);
    expect(h.calls).toHaveLength(2);
    expect((e as Error).message).not.toContain('ya29');
  });
  it('401 then fresh token succeeds', async () => {
    const tokens = [TOKEN, TOKEN2];
    const h = harness((c) => (c.headers.Authorization === `Bearer ${TOKEN2}` ? json(cafe) : json({}, 401)));
    const g = new GooglePlacesProvider({ auth: { kind: 'oauth', getToken: async () => tokens.shift() ?? null, projectId: PROJECT }, fetch: h.fetch });
    expect((await g.details({ placeId: 'ChIJcafeCentral1' }))?.name).toBe('Café Central');
    expect(h.calls).toHaveLength(2);
  });
  it.each([
    ['PERMISSION_DENIED', 403, 'Places API (New) has not been used in project demo-project-123 before or it is disabled.'],
    ['SERVICE_DISABLED', 403, 'Places API (New) is disabled.'],
    ['FAILED_PRECONDITION', 400, 'The request is missing a valid billing account.'],
  ])('%s -> google_forbidden carrying Google message', async (status, http, message) => {
    const h = harness(() => json({ error: { code: http, message: `${message} ${TOKEN}`, status } }, http));
    const { g } = oauthProvider(h);
    const e = (await g.details({ placeId: 'ChIJabcdef' }).catch((x: unknown) => x)) as ProviderError;
    expect(e).toMatchObject({ status: 403, code: 'google_forbidden' });
    expect(e.message).toContain(message);
    expect(e.message).not.toContain(TOKEN);
  });
  it('429 -> quota_exhausted', async () => {
    const h = harness(() => json({ error: { status: 'RESOURCE_EXHAUSTED', message: 'x' } }, 429));
    const { g } = oauthProvider(h);
    await expect(g.details({ placeId: 'ChIJabcdef' })).rejects.toMatchObject({ status: 429, code: 'quota_exhausted' });
  });
});

describe('budget, cache, dedupe', () => {
  it('throws session_budget once exhausted; cache hits are free', async () => {
    const h = harness(() => json({ places: [cafe] }));
    const { g } = oauthProvider(h, { budget: 2 });
    const ref = (i: number) => ({ name: 'Café Central', lat: 48.2103 + i * 0.001, lng: 16.3657 });
    await g.details(ref(0));
    await g.details(ref(0)); // cached
    await g.details(ref(1));
    expect(g.requestsUsed).toBe(2);
    await expect(g.details(ref(2))).rejects.toMatchObject({ status: 429, code: 'session_budget' });
    expect(h.calls).toHaveLength(2);
  });
  it('dedupes in-flight identical lookups', async () => {
    const h = harness(async () => json({ places: [cafe] }));
    const { g } = oauthProvider(h);
    const ref = { name: 'Café Central', lat: 48.2103, lng: 16.3657 };
    await Promise.all([g.details(ref), g.details(ref), g.details(ref)]);
    expect(h.calls).toHaveLength(1);
  });
  it('caches for the session only and never keys/values with tokens; misses are cached', async () => {
    const h = harness(() => json({ places: [wrongPlace] }));
    const { g, cache } = oauthProvider(h);
    const put = vi.spyOn(cache, 'put');
    expect(await g.details({ name: 'Blue Door Bakery', lat: 48.2103, lng: 16.3657 })).toBeNull();
    expect(await g.details({ name: 'Blue Door Bakery', lat: 48.2103, lng: 16.3657 })).toBeNull();
    expect(h.calls).toHaveLength(1);
    for (const [k, v, ttl] of put.mock.calls) {
      expect(k).not.toContain('ya29');
      expect(v).not.toContain('ya29');
      expect(ttl).toBeLessThanOrEqual(12 * 3600);
    }
  });
});

describe('field masks and request bodies', () => {
  it('text search: pageSize 3, 300 m bias, mask without Atmosphere fields', async () => {
    const h = harness(() => json({ places: [cafe] }));
    const { g } = oauthProvider(h);
    await g.details({ name: 'Café Central', lat: 48.2103, lng: 16.3657 });
    const c = h.calls[0]!;
    expect(c.url).toBe('https://places.googleapis.com/v1/places:searchText');
    expect(c.body).toMatchObject({ textQuery: 'Café Central', pageSize: 3, locationBias: { circle: { radius: 300, center: { latitude: 48.2103, longitude: 16.3657 } } } });
    expect(c.headers['X-Goog-FieldMask']).toBe(LIST_MASK);
    const fields = LIST_MASK.split(',');
    for (const f of ['places.id', 'places.displayName', 'places.location', 'places.types', 'places.primaryType', 'places.rating', 'places.userRatingCount', 'places.priceLevel', 'places.regularOpeningHours', 'places.photos', 'places.googleMapsUri', 'places.websiteUri']) expect(fields).toContain(f);
    expect(LIST_MASK).not.toMatch(/reviews|editorialSummary|serves|delivery|generativeSummary/);
  });
  it('name-only: no bias, regionCode from country', async () => {
    const h = harness(() => json({ places: [cafe] }));
    const { g } = oauthProvider(h);
    await g.details({ name: 'Café Central', countryCode: 'at' });
    expect(h.calls[0]!.body).toEqual({ textQuery: 'Café Central', pageSize: 3, regionCode: 'AT' });
  });
  it('place details by id uses the unprefixed mask via GET', async () => {
    const h = harness(() => json(cafe));
    const { g } = oauthProvider(h);
    const p = await g.details({ placeId: 'ChIJcafeCentral1' });
    expect(h.calls[0]).toMatchObject({ method: 'GET', url: 'https://places.googleapis.com/v1/places/ChIJcafeCentral1' });
    expect(h.calls[0]!.headers['X-Goog-FieldMask']).toBe(DETAIL_MASK);
    expect(DETAIL_MASK).not.toContain('places.');
    expect(p?.matchConfidence).toBe(1);
  });
  it('nearby: type groups, 20 results, popularity, no Atmosphere', async () => {
    const h = harness(() => json({ places: [] }));
    const { g } = oauthProvider(h);
    await g.nearby({ lat: 48.2, lng: 16.37, radiusM: 2000 });
    expect(h.calls).toHaveLength(3);
    for (const c of h.calls) {
      expect(c.url).toBe('https://places.googleapis.com/v1/places:searchNearby');
      expect(c.body).toMatchObject({ maxResultCount: 20, rankPreference: 'POPULARITY', locationRestriction: { circle: { radius: 2000 } } });
      expect((c.body!.includedTypes as string[]).length).toBeLessThanOrEqual(50);
      expect(c.headers['X-Goog-FieldMask']).toBe(LIST_MASK);
    }
    // The three group requests start concurrently (async cache-key hashing), so their order is not fixed.
    const groups = h.calls.map((c) => c.body!.includedTypes as string[]);
    const food = groups.find((t) => t.includes('restaurant'));
    expect(food).toBeDefined();
    expect(food).toContain('cafe');
    expect(food).not.toContain('museum');
  });
  it('NEARBY_TYPES map back to their category and avoid non-filterable types', () => {
    for (const [cat, types] of Object.entries(NEARBY_TYPES)) {
      if (cat === 'other') continue;
      for (const t of types) expect(typesToCategory([t])).toBe(cat);
    }
    const all = Object.values(NEARBY_TYPES).flat();
    for (const bad of ['lookout', 'viewpoint', 'place_of_worship', 'nature_reserve', 'waterfall']) expect(all).not.toContain(bad);
  });
});

describe('match selection', () => {
  const parse = (...g: GPlace[]) => g.map((x) => parseGooglePlace(x)!);
  it('positive: accent/stop-word variants within 300 m', async () => {
    const h = harness(() => json({ places: [wrongPlace, cafe] }));
    const { g } = oauthProvider(h);
    const p = await g.details({ name: 'Cafe Central, Vienna', lat: 48.2102, lng: 16.3655 });
    expect(p).toMatchObject({ placeId: 'ChIJcafeCentral1', source: 'google', rating: 4.4, ratingCount: 21000, priceLevel: 2, category: 'cafe' });
    expect(p!.matchConfidence).toBeGreaterThan(0.8);
    expect(p!.photos).toEqual(['places/ChIJcafeCentral1/photos/AbCd_1', 'places/ChIJcafeCentral1/photos/EfGh-2']);
    expect(p!.photoCredits?.[0]).toBe('https://maps.google.com/maps/contrib/1');
    expect(p!.photoAttributions?.[0]).toEqual([{ name: 'Jane Doe', uri: 'https://maps.google.com/maps/contrib/1' }]);
  });
  it('negative: nearby but different place -> null', () => {
    expect(pickGoogleMatch({ name: 'Blue Door Bakery', at: { lat: 48.2103, lng: 16.3657 } }, parse(wrongPlace))).toBeNull();
  });
  it('negative: same name but far away -> null', () => {
    const far = { ...cafe, location: { latitude: 48.25, longitude: 16.4 } };
    expect(pickGoogleMatch({ name: 'Café Central', at: { lat: 48.2103, lng: 16.3657 } }, parse(far))).toBeNull();
  });
  it('non-Latin names', () => {
    const kinkaku: GPlace = { id: 'ChIJkinkaku0001', displayName: { text: '金閣寺 (鹿苑寺)' }, location: { latitude: 35.0394, longitude: 135.7292 }, types: ['buddhist_temple', 'tourist_attraction'] };
    const m = pickGoogleMatch({ name: '金閣寺', at: { lat: 35.0393, lng: 135.7291 } }, parse(kinkaku))!;
    expect(m.place.placeId).toBe('ChIJkinkaku0001');
    expect(m.place.category).toBe('culture');
    const cyr: GPlace = { id: 'ChIJkremlin0001', displayName: { text: 'Московский Кремль' }, location: { latitude: 55.752, longitude: 37.6175 }, types: ['castle'] };
    expect(pickGoogleMatch({ name: 'Московский Кремль', at: { lat: 55.7521, lng: 37.6176 } }, parse(cyr))).not.toBeNull();
    expect(pickGoogleMatch({ name: 'Кремль', at: { lat: 55.7521, lng: 37.6176 } }, parse(wrongPlace))).toBeNull();
  });
  it('name-only needs a strong name match; cid is a certain tie-breaker', () => {
    expect(pickGoogleMatch({ name: 'Café Central' }, parse(cafe))).not.toBeNull();
    expect(pickGoogleMatch({ name: 'Cafe Sperl' }, parse(cafe))).toBeNull();
    expect(pickGoogleMatch({ name: 'Some other label', cid: '555' }, parse(cafe))?.confidence).toBe(0.98);
  });
});

describe('parsing', () => {
  it('price enums', () => {
    const lv = (priceLevel: string) => parseGooglePlace({ id: 'x', displayName: { text: 'N' }, priceLevel })!.priceLevel;
    expect([lv('PRICE_LEVEL_FREE'), lv('PRICE_LEVEL_INEXPENSIVE'), lv('PRICE_LEVEL_MODERATE'), lv('PRICE_LEVEL_EXPENSIVE'), lv('PRICE_LEVEL_VERY_EXPENSIVE'), lv('PRICE_LEVEL_UNSPECIFIED')]).toEqual([0, 1, 2, 3, 4, null]);
  });
  it('midnight-crossing periods and 24 h places', () => {
    const h = parseHours({ periods: [
      { open: { day: 6, hour: 20, minute: 0 }, close: { day: 0, hour: 3, minute: 0 } }, // Sat -> Sun 03:00
      { open: { day: 5, hour: 22, minute: 30 }, close: { day: 5, hour: 1, minute: 0 } }, // same-day close <= open
    ] })!;
    expect(h[6]).toEqual([{ open: 1200, close: 1440 + 180 }]);
    expect(h[5]).toEqual([{ open: 1350, close: 1440 + 60 }]);
    const full = parseHours({ periods: [{ open: { day: 0, hour: 0, minute: 0 } }] })!;
    expect(full.every((d) => d.length === 1 && d[0]!.open === 0 && d[0]!.close === 1440)).toBe(true);
  });
});

describe('photos', () => {
  it('resolvePhoto uses skipHttpRedirect, auth headers, credits; session cached', async () => {
    const h = harness((c) =>
      c.url.includes('/media') ? json({ name: 'places/ChIJcafeCentral1/photos/AbCd_1/media', photoUri: 'https://lh3.googleusercontent.com/places/abc=s800' }) : json({ places: [cafe] }),
    );
    const { g } = oauthProvider(h);
    await g.details({ name: 'Café Central', lat: 48.2103, lng: 16.3657 });
    const r = await g.resolvePhoto('places/ChIJcafeCentral1/photos/AbCd_1', 800);
    expect(r).toEqual({ url: 'https://lh3.googleusercontent.com/places/abc=s800', credits: [{ name: 'Jane Doe', uri: 'https://maps.google.com/maps/contrib/1' }] });
    const c = h.calls[1]!;
    expect(c.url).toBe('https://places.googleapis.com/v1/places/ChIJcafeCentral1/photos/AbCd_1/media?maxWidthPx=800&skipHttpRedirect=true');
    expect(c.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    await g.resolvePhoto('places/ChIJcafeCentral1/photos/AbCd_1', 800);
    expect(h.calls).toHaveLength(2);
  });
  it('rejects forged names, maps 404 to null, clamps width', async () => {
    const h = harness(() => json({}, 404));
    const { g } = oauthProvider(h);
    expect(await g.resolvePhoto('../../etc', 400)).toBeNull();
    expect(await g.resolvePhoto('places/ChIJabcdef/photos/zzzz', 99999)).toBeNull();
    expect(h.calls[0]!.url).toContain('maxWidthPx=4800');
  });
});

describe('nearby merge + filters', () => {
  it('dedupes, applies filters client-side, honours limit', async () => {
    const mk = (id: string, name: string, rating: number, count: number, price: string, types: string[]): GPlace => ({
      id, displayName: { text: name }, location: { latitude: 48.2, longitude: 16.37 }, types, primaryType: types[0], rating, userRatingCount: count, priceLevel: price,
      regularOpeningHours: { periods: [{ open: { day: 1, hour: 10, minute: 0 }, close: { day: 1, hour: 23, minute: 0 } }] },
    });
    const late = mk('ChIJlate000001', 'Late Bistro', 4.6, 900, 'PRICE_LEVEL_MODERATE', ['restaurant']);
    const early: GPlace = { ...mk('ChIJearly00001', 'Early Diner', 4.7, 900, 'PRICE_LEVEL_MODERATE', ['restaurant']), regularOpeningHours: { periods: [{ open: { day: 1, hour: 7, minute: 0 }, close: { day: 1, hour: 15, minute: 0 } }] } };
    const pricey = mk('ChIJpricey00001', 'Pricey Place', 4.8, 900, 'PRICE_LEVEL_VERY_EXPENSIVE', ['restaurant']);
    const lowRated = mk('ChIJlow0000001', 'Meh Cafe', 3.2, 900, 'PRICE_LEVEL_INEXPENSIVE', ['cafe']);
    const fewRatings = mk('ChIJfew0000001', 'New Cafe', 4.9, 3, 'PRICE_LEVEL_INEXPENSIVE', ['cafe']);
    const closed: GPlace = { ...mk('ChIJgone0000001', 'Gone Cafe', 5, 999, 'PRICE_LEVEL_INEXPENSIVE', ['cafe']), businessStatus: 'CLOSED_PERMANENTLY' };
    const h = harness((c) => {
      const types = c.body!.includedTypes as string[];
      return json({ places: types.includes('restaurant') ? [late, early, pricey, lowRated, fewRatings, late, closed] : [] });
    });
    const { g } = oauthProvider(h);
    const out = await g.nearby({ lat: 48.2, lng: 16.37, radiusM: 1500, minRating: 4, minRatings: 50, maxPrice: 3, openAfter21: true });
    expect(out.map((p) => p.name)).toEqual(['Late Bistro']);
    const all = await g.nearby({ lat: 48.2, lng: 16.37, radiusM: 1500, categories: ['food', 'cafe'], limit: 2 });
    expect(all).toHaveLength(2);
    expect(h.calls.filter((c) => c.url.endsWith(':searchNearby'))).toHaveLength(3); // second query reuses the session-cached food+cafe group
  });
});
