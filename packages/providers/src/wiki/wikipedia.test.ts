import { describe, expect, it } from 'vitest';
import { MemoryCache } from '../core';
import { setGeocodeSpacing } from '../geocode';
import { photoFromP18, photoFromThumbnail } from './images';
import { KEYWORDS, MAX_NOMINATIM_REQUESTS, nominatimNearby, placeFromHit, popularityFromImportance, searchUrl, viewbox, type NominatimHit } from './nominatimNearby';
import { geoSearchUrl, parseGeoSearch, wikipediaNearby } from './wikipediaNearby';

const page = (title: string, description: string | undefined, qid: string | undefined, o: { thumb?: string; lat?: number; lng?: number } = {}) => ({
  title,
  ...(description ? { description } : {}),
  coordinates: [{ lat: o.lat ?? 41.01, lon: o.lng ?? 28.98 }],
  ...(o.thumb ? { thumbnail: { source: o.thumb } } : {}),
  ...(qid ? { pageprops: { wikibase_item: qid } } : {}),
});
const THUMB = 'https://thumb.wikimedia.org/wikipedia/commons/thumb/4/4a/Test_Tower_001.jpeg/400px-Test_Tower_001.jpeg';

describe('Wikipedia GeoSearch', () => {
  it('url: radius capped at 10 km, 50 pages, thumbnail + QID props', () => {
    const u = geoSearchUrl('en', 41.0082, 28.9784, 50_000);
    expect(u).toContain('generator=geosearch');
    expect(u).toContain('ggscoord=41.00820|28.97840');
    expect(u).toContain('ggsradius=10000');
    expect(u).toContain('ggslimit=50');
    expect(u).toContain('colimit=50');
    expect(u).toContain('origin=*');
  });

  it('keeps places with QID + coordinates + a classifiable description; drops events, states, people', () => {
    const pages = [
      page('Test Tower', 'Medieval tower in Teststadt', 'Q10', { thumb: THUMB }),
      page('Test Tower Museum (Teststadt)', 'Museum in Teststadt', 'Q11'),
      page('Test Song Contest 2004', 'Annual song contest', 'Q12'),
      page('Old Test City', 'Capital of the Test Empire', 'Q13'),
      page('Jane Example', 'American singer', 'Q14'),
      page('No QID Mosque', 'Mosque in Teststadt', undefined),
      page('No Description', undefined, 'Q16'),
      { title: 'No Coords Park', description: 'Park in Teststadt', pageprops: { wikibase_item: 'Q17' } },
    ];
    for (const json of [{ query: { pages } }, { query: { pages: Object.fromEntries(pages.map((p, i) => [String(i), p])) } }]) {
      const out = parseGeoSearch(json);
      expect(out.map((p) => p.name)).toEqual(['Test Tower', 'Test Tower Museum']);
      expect(out[0]).toMatchObject({ placeId: 'wd:Q10', wikidata: 'Q10', wikipedia: 'en:Test Tower', source: 'wikipedia', category: 'viewpoint', popularity: 30 });
      expect(out[0]?.photos).toEqual(['https://commons.wikimedia.org/wiki/Special:FilePath/Test_Tower_001.jpeg?width=800']);
      expect(out[0]?.photoCredits).toEqual(['https://commons.wikimedia.org/wiki/File:Test_Tower_001.jpeg']);
      expect(out[1]?.popularity).toBe(25);
      expect(out[1]?.photos).toEqual([]);
    }
  });

  it('fetches once and caches; HTTP errors and API errors fail', async () => {
    let n = 0;
    const f = (async () => (n++, new Response(JSON.stringify({ query: { pages: [page('Test Tower', 'Tower in Teststadt', 'Q10')] } }), { status: 200 }))) as unknown as typeof fetch;
    const cache = new MemoryCache();
    const a = await wikipediaNearby({ fetch: f, cache }, { lat: 41, lng: 29, radiusM: 3000 });
    expect(a).toHaveLength(1);
    await wikipediaNearby({ fetch: f, cache }, { lat: 41, lng: 29, radiusM: 3000 });
    expect(n).toBe(1);
    const bad = (async () => new Response('x', { status: 503 })) as unknown as typeof fetch;
    await expect(wikipediaNearby({ fetch: bad, cache: new MemoryCache() }, { lat: 1, lng: 1, radiusM: 1000 })).rejects.toThrow(/Wikipedia/);
    const apiErr = (async () => new Response(JSON.stringify({ error: { code: 'x' } }), { status: 200 })) as unknown as typeof fetch;
    await expect(wikipediaNearby({ fetch: apiErr, cache: new MemoryCache() }, { lat: 1, lng: 1, radiusM: 1000 })).rejects.toThrow();
  });
});

describe('Wikimedia image URLs', () => {
  it('P18 values and thumbnails become Special:FilePath URLs with a credit page', () => {
    expect(photoFromP18('http://commons.wikimedia.org/wiki/Special:FilePath/A%20b.jpg', 400)).toEqual({
      url: 'https://commons.wikimedia.org/wiki/Special:FilePath/A_b.jpg?width=400',
      credit: 'https://commons.wikimedia.org/wiki/File:A_b.jpg',
    });
    expect(photoFromP18('http://commons.wikimedia.org/wiki/Special:FilePath/Plan.svg', 400)).toBeNull();
    expect(photoFromThumbnail('https://upload.wikimedia.org/wikipedia/commons/f/f3/Orig.jpg', 'en', 400)?.url).toContain('Special:FilePath/Orig.jpg');
    // a file that lives on the wiki itself keeps its thumbnail
    const local = 'https://upload.wikimedia.org/wikipedia/en/thumb/a/ab/Local_logo.png/400px-Local_logo.png';
    expect(photoFromThumbnail(local, 'en', 800)).toEqual({ url: local, credit: 'https://en.wikipedia.org/wiki/File:Local_logo.png' });
    expect(photoFromThumbnail('https://example.test/x.jpg', 'en', 800)).toBeNull();
  });
});

const hit = (o: Partial<NominatimHit> & { name: string }): NominatimHit => ({
  osm_type: 'node',
  osm_id: 1,
  lat: '41.01',
  lon: '28.98',
  category: 'amenity',
  type: 'cafe',
  importance: 0.00008,
  extratags: null,
  ...o,
});

describe('Nominatim everyday places', () => {
  it('maps class/type with the OSM category table, hours, website, wikidata, popularity', () => {
    const cafe = placeFromHit(
      hit({ name: 'Corner Test Cafe', osm_id: 7, extratags: { opening_hours: 'Mo-Su 08:00-23:00', website: 'https://cafe.example.test', wikidata: 'Q55' }, address: { road: 'Test Street', house_number: '4', city: 'Teststadt', country_code: 'tr' } }),
    )!;
    expect(cafe).toMatchObject({ placeId: 'osm:node/7', category: 'cafe', source: 'osm', wikidata: 'Q55', website: 'https://cafe.example.test', address: 'Test Street 4, Teststadt', countryCode: 'TR', providerTypes: ['amenity=cafe'], visitMinutes: 40, indoor: true });
    expect(cafe.hours?.[1]).toEqual([{ open: 480, close: 1380 }]);
    expect(cafe.popularity).toBe(15);
    expect(placeFromHit(hit({ name: 'Test Bistro', type: 'restaurant' }))?.category).toBe('food');
    expect(placeFromHit(hit({ name: 'Test Bakery', category: 'shop', type: 'bakery' }))?.category).toBe('cafe');
    expect(placeFromHit(hit({ name: 'Test Mall', category: 'shop', type: 'mall' }))?.category).toBe('shopping');
    expect(placeFromHit(hit({ name: 'Test Museum', category: 'tourism', type: 'museum', importance: 0.5 }))?.popularity).toBe(30);
    expect(placeFromHit(hit({ name: '', type: 'cafe' }))).toBeNull();
    expect(placeFromHit(hit({ name: 'Test Bank', type: 'bank' }))).toBeNull(); // not one of the categories
    expect(placeFromHit(hit({ name: 'X', lat: 'nope' }))).toBeNull();
    expect(placeFromHit(hit({ name: 'Photo Cafe', extratags: { wikimedia_commons: 'File:Photo Cafe.jpg' } }))?.photos[0]).toContain('Photo_Cafe.jpg');
    expect(popularityFromImportance(0.9, true)).toBe(69);
    expect(popularityFromImportance(undefined, false)).toBe(0);
  });

  it('bounded special-phrase URL', () => {
    const u = searchUrl(KEYWORDS[0]!, { lat: 41, lng: 29 }, 5);
    expect(u).toContain('q=restaurant');
    expect(u).toContain('bounded=1');
    expect(u).toContain('extratags=1');
    expect(u).toContain('limit=40');
    // food keywords stay within 2 km
    expect(u).toContain(`viewbox=${viewbox({ lat: 41, lng: 29 }, 2)}`);
    expect(searchUrl(KEYWORDS.find((k) => k.q === 'museum')!, { lat: 41, lng: 29 }, 5)).toContain(`viewbox=${viewbox({ lat: 41, lng: 29 }, 5)}`);
    const [w, n, e, s] = viewbox({ lat: 0, lng: 0 }, 1.1132).split(',').map(Number);
    expect([w, n, e, s]).toEqual([-0.01, 0.01, 0.01, -0.01]);
  });

  it('one request per keyword (<= 8), most valuable first, category filter, dedupe, partial failure, abort', async () => {
    setGeocodeSpacing(0);
    const asked: string[] = [];
    const f = (async (url: string) => {
      const q = new URL(url).searchParams.get('q') ?? '';
      asked.push(q);
      if (q === 'bakery') return new Response('nope', { status: 500 });
      const i = asked.length;
      return new Response(JSON.stringify([hit({ name: `${q} one`, osm_id: i, category: q === 'museum' ? 'tourism' : q === 'park' ? 'leisure' : q === 'restaurant' ? 'amenity' : 'amenity', type: q === 'museum' ? 'museum' : q === 'park' ? 'park' : q === 'restaurant' ? 'restaurant' : 'cafe' }), hit({ name: 'Duplicate', osm_id: 99, type: 'cafe' })]), { status: 200 });
    }) as unknown as typeof fetch;
    const batches: string[] = [];
    const r = await nominatimNearby({ fetch: f, cache: new MemoryCache() }, { lat: 41.01, lng: 28.98, radiusM: 5000, onBatch: (_i, k) => batches.push(k) });
    expect(asked).toEqual(['restaurant', 'cafe', 'museum', 'park', 'bakery', 'market', 'mall', 'viewpoint']);
    expect(asked.length).toBeLessThanOrEqual(MAX_NOMINATIM_REQUESTS);
    expect(batches).toHaveLength(7); // bakery failed
    expect(r.failed).toBe(1);
    expect(r.items.filter((p) => p.name === 'Duplicate')).toHaveLength(1);

    asked.length = 0;
    await nominatimNearby({ fetch: f, cache: new MemoryCache() }, { lat: 41.01, lng: 28.98, radiusM: 5000, categories: ['cafe'] });
    expect(asked).toEqual(['cafe', 'bakery']);

    const dead = (async () => new Response('x', { status: 429 })) as unknown as typeof fetch;
    await expect(nominatimNearby({ fetch: dead, cache: new MemoryCache() }, { lat: 41, lng: 29, radiusM: 5000, categories: ['food'] })).rejects.toThrow(/Nominatim/);

    const ac = new AbortController();
    ac.abort();
    await expect(nominatimNearby({ fetch: f, cache: new MemoryCache() }, { lat: 41, lng: 29, radiusM: 5000, signal: ac.signal })).rejects.toMatchObject({ code: 'aborted' });
  });
});
