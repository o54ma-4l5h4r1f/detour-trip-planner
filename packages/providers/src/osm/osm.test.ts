import { beforeEach, describe, expect, it } from 'vitest';
import { MemoryCache, ProviderError } from '../core';
import { setGeocodeSpacing } from '../geocode';
import { MockPlacesProvider } from '../places/mock';
import { GooglePlacesProvider } from '../places/google';
import { bestNameScore, nameSimilarity, pickBest, type OsmElement } from './match';
import { OsmPlacesProvider, popularityFromTags } from './OsmPlacesProvider';
import { OverpassClient } from './overpass';
import { commonsFromTags, resizePhotoUrl } from './photos';

beforeEach(() => setGeocodeSpacing(0));

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const overpassBody = (elements: unknown[]): Response => json({ version: 0.6, elements });
const queryOf = (init?: RequestInit): string => new URLSearchParams(String(init?.body ?? '')).get('data') ?? '';

const BLUE: OsmElement = {
  type: 'way',
  id: 1,
  center: { lat: 41.0054, lon: 28.9768 },
  tags: {
    name: 'Sultanahmet Camii',
    'name:en': 'Blue Mosque',
    'name:ar': 'مسجد السلطان أحمد',
    'name:tr': 'Sultanahmet Camii',
    amenity: 'place_of_worship',
    tourism: 'attraction',
    historic: 'mosque',
    wikidata: 'Q12506',
    wikipedia: 'en:Blue Mosque, Istanbul',
    opening_hours: 'Mo-Su 08:30-18:00; PH off',
    website: 'https://example.org/blue',
    phone: '+90 212 0000000',
  },
};
const DECOYS: OsmElement[] = [
  { type: 'node', id: 2, lat: 41.0056, lon: 28.9770, tags: { name: 'Blue Moon Bar', amenity: 'bar' } },
  { type: 'node', id: 3, lat: 41.0052, lon: 28.9765, tags: { name: 'Sultanahmet Park', leisure: 'park' } },
  { type: 'node', id: 4, lat: 41.0055, lon: 28.9769, tags: { name: 'Hotel Mavi', tourism: 'hotel' } },
];

describe('name similarity', () => {
  it.each([
    ['Blue Mosque', 'Blue Mosque', 1],
    ['The Blue Mosque', 'blue mosque', 0.9],
    ['CAFÉ  Central', 'Cafe Central', 0.9],
    ['Hotel Adlon', 'Adlon', 0.9],
    ['Ayasofya', 'AYASOFYA', 0.9],
    ['İstiklal Caddesi', 'Istiklal Caddesi', 0.9],
    ['Café de Flore', 'Cafe de Flore', 0.9],
    ['مسجد السلطان أحمد', 'مسجد السلطان أحمد', 0.9],
    ['東京タワー', '東京タワー', 0.9],
    ['Hagia Sofia', 'Hagia Sophia', 0.55],
    ["McDonald's", 'McDonalds', 0.55],
  ])('similar: %s ~ %s', (a, b, min) => expect(nameSimilarity(a, b)).toBeGreaterThanOrEqual(min));

  it.each([
    ['Blue Mosque', 'Blue Moon Bar'],
    ['Blue Mosque', 'Hotel Mavi'],
    ['Starbucks', 'Burger King'],
    ['Mosque', 'Hagia Sophia Mosque'],
    ['مسجد السلطان أحمد', 'Sultanahmet Park'],
    ['東京タワー', '大阪城'],
    ['Louvre Museum', 'Museum of Modern Art'],
  ])('different: %s !~ %s', (a, b) => expect(nameSimilarity(a, b)).toBeLessThan(0.55));

  it('matches against name:en, local, alt names', () => {
    expect(bestNameScore('Blue Mosque', BLUE.tags ?? {})).toBe(1);
    expect(bestNameScore('Sultanahmet Camii', BLUE.tags ?? {})).toBe(1);
    expect(bestNameScore('مسجد السلطان أحمد', BLUE.tags ?? {})).toBe(1);
    expect(bestNameScore('X', { name: 'Y', alt_name: 'Blue Gate;Old Gate' })).toBeLessThan(0.3);
    expect(bestNameScore('Old Gate', { name: 'Y', alt_name: 'Blue Gate;Old Gate' })).toBe(1);
  });

  it('prefers a real POI over a same-named pedestrian way (Colosseum case seen live)', () => {
    const way: OsmElement = { type: 'way', id: 7, center: { lat: 41.89019, lon: 12.49242 }, tags: { name: 'Colosseo', 'name:en': 'Colosseum', highway: 'pedestrian' } };
    const poi: OsmElement = { type: 'relation', id: 8, center: { lat: 41.8902, lon: 12.4922 }, tags: { name: 'Colosseo', 'name:en': 'Colosseum', tourism: 'attraction', historic: 'amphitheatre' } };
    const r = pickBest('Colosseum', { lat: 41.8902, lng: 12.4924 }, [way, poi], 120);
    expect(r?.best.element.id).toBe(8);
    expect(r?.best.score).toBeLessThanOrEqual(1);
  });

  it('uses the part before the first comma for long saved names', () => {
    const r = pickBest('Blue Mosque, Istanbul, Turkey', { lat: 41.0054, lng: 28.9768 }, [BLUE, ...DECOYS], 120);
    expect(r?.confident).toBe(true);
    expect(r?.best.element.id).toBe(1);
  });
});

function overpassFetch(elements: OsmElement[], log: string[] = []): typeof fetch {
  return async (input) => {
    const url = String(input);
    log.push(url);
    if (url.includes('/interpreter')) return overpassBody(elements);
    if (url.includes('wikidata.org')) {
      return json({ claims: url.includes('P18') ? { P18: [{ mainsnak: { datavalue: { value: 'Blue Mosque Special.jpg' } } }] } : { P373: [{ mainsnak: { datavalue: { value: 'Blue Mosque, Istanbul' } } }] } });
    }
    if (url.includes('list=categorymembers')) {
      return json({ query: { categorymembers: [{ title: 'File:Cat A.jpg' }, { title: 'File:Plan.svg' }, { title: 'File:Cat B.png' }] } });
    }
    return new Response('nope', { status: 404 });
  };
}

const mk = (f: typeof fetch, extra: Record<string, unknown> = {}): OsmPlacesProvider =>
  new OsmPlacesProvider({ fetch: f, cache: new MemoryCache(), gapMs: 0, backoffMs: 0, sleep: async () => undefined, ...extra });

describe('details with coordinates', () => {
  it('matches the right object and maps it', async () => {
    const log: string[] = [];
    const p = mk(overpassFetch([BLUE, ...DECOYS], log));
    const d = await p.details({ name: 'Blue Mosque', lat: 41.0054, lng: 28.9768 });
    expect(d).not.toBeNull();
    expect(d?.placeId).toBe('osm:way/1');
    expect(d?.category).toBe('culture');
    expect(d?.resolved).toBe(true);
    expect(d?.source).toBe('osm');
    expect(d?.matchConfidence).toBeGreaterThan(0.9);
    expect(d?.hours?.[1]).toEqual([{ open: 510, close: 1080 }]);
    expect(d?.website).toBe('https://example.org/blue');
    expect(d?.phone).toBe('+90 212 0000000');
    expect(d?.wikidata).toBe('Q12506');
    expect(d?.wikipedia).toBe('en:Blue Mosque, Istanbul');
    expect(d?.providerTypes).toEqual(['tourism=attraction', 'historic=mosque']);
    expect(d?.indoor).toBe(true);
    expect(d?.rating).toBeNull();
    expect(d?.visitMinutes).toBe(60);
    expect(d?.popularity).toBeGreaterThan(60);
    // photos: Wikidata P18 + Commons category (svg filtered out)
    expect(d?.photos[0]).toBe('https://commons.wikimedia.org/wiki/Special:FilePath/Blue_Mosque_Special.jpg?width=800');
    expect(d?.photos).toHaveLength(3);
    expect(d?.photoCredits?.[0]).toBe('https://commons.wikimedia.org/wiki/File:Blue_Mosque_Special.jpg');
    expect(log.filter((u) => u.includes('/interpreter'))).toHaveLength(1);
    const q = (await p.details({ name: 'Blue Mosque', lat: 41.0054, lng: 28.9768 })) as unknown;
    expect(q).toBeTruthy();
  });

  it('matches a non-Latin saved name against name:ar', async () => {
    const d = await mk(overpassFetch([BLUE, ...DECOYS])).details({ name: 'مسجد السلطان أحمد', lat: 41.0054, lng: 28.9768 });
    expect(d?.placeId).toBe('osm:way/1');
  });

  it('low confidence: returns only what is certain, never another place\'s hours', async () => {
    const log: string[] = [];
    const d = await mk(overpassFetch([BLUE, ...DECOYS], log)).details({ name: 'Totally Unrelated Bakery', lat: 41.0054, lng: 28.9768 });
    expect(d?.name).toBe('Totally Unrelated Bakery');
    expect(d?.coords).toEqual({ lat: 41.0054, lng: 28.9768 });
    expect(d?.category).toBe('other');
    expect(d?.hours).toBeNull();
    expect(d?.photos).toEqual([]);
    expect(d?.wikidata).toBeUndefined();
    expect(d?.website).toBeUndefined();
    expect(d?.resolved).toBe(true);
    expect(d?.matchConfidence).toBeLessThan(0.6);
    expect(log.filter((u) => u.includes('/interpreter'))).toHaveLength(2); // 120 m then widened to 400 m
    expect(queryOf({ body: new URLSearchParams({ data: '' }) })).toBe('');
  });

  it('widens the search once (400 m) and finds a farther object', async () => {
    const far: OsmElement = { type: 'node', id: 9, lat: 41.0054 + 0.0027, lon: 28.9768, tags: { name: 'Far Museum', tourism: 'museum', opening_hours: 'Tu-Su 10:00-17:00' } }; // ~300 m
    const queries: string[] = [];
    const f: typeof fetch = async (_input, init) => {
      queries.push(queryOf(init));
      return overpassBody(queries.length === 1 ? [] : [far]);
    };
    const d = await mk(f).details({ name: 'Far Museum', lat: 41.0054, lng: 28.9768 });
    expect(queries).toHaveLength(2);
    expect(queries[0]).toContain('around:120');
    expect(queries[1]).toContain('around:400');
    expect(d?.placeId).toBe('osm:node/9');
    expect(d?.hours?.[2]).toEqual([{ open: 600, close: 1020 }]);
  });

  it('looks up osm:<type>/<id> placeIds directly', async () => {
    const queries: string[] = [];
    const f: typeof fetch = async (_i, init) => {
      queries.push(queryOf(init));
      return overpassBody([BLUE]);
    };
    const d = await mk(f).details({ placeId: 'osm:way/1' });
    expect(queries[0]).toContain('way(1)');
    expect(d?.matchConfidence).toBe(1);
  });

  it('returns null without any name', async () => {
    expect(await mk(overpassFetch([])).details({ lat: 1, lng: 2 })).toBeNull();
  });

  it('propagates ProviderError when every Overpass mirror fails', async () => {
    const f: typeof fetch = async () => new Response('busy', { status: 429 });
    await expect(mk(f).details({ name: 'X', lat: 1, lng: 2 })).rejects.toBeInstanceOf(ProviderError);
  });
});

describe('details by name (Nominatim)', () => {
  const hit = {
    osm_type: 'relation',
    osm_id: 18055570,
    lat: '41.0053843',
    lon: '28.9768534',
    category: 'amenity',
    type: 'place_of_worship',
    importance: 0.7,
    name: 'Sultan Ahmet Camii',
    display_name: 'Blue Mosque, Sultan Ahmet, Fatih, Istanbul, Türkiye',
    address: { country_code: 'tr', city: 'Istanbul' },
    namedetails: { name: 'Sultan Ahmet Camii', 'name:en': 'Blue Mosque' },
    extratags: { opening_hours: 'Mo-Su 09:00-19:00', wikidata: 'Q12506' },
  };

  it('falls back from the full string to "first, last"', async () => {
    const urls: string[] = [];
    const f: typeof fetch = async (input) => {
      const u = String(input);
      urls.push(u);
      if (u.includes('nominatim')) return json(urls.filter((x) => x.includes('nominatim')).length === 1 ? [] : [hit]);
      return new Response('', { status: 404 });
    };
    const d = await mk(f).details({ ftid: '0x1:0x2', name: 'Blue Mosque, Sultan Ahmet, Istanbul, Türkiye' });
    const noms = urls.filter((u) => u.includes('nominatim'));
    expect(noms).toHaveLength(2);
    expect(noms[0]).toContain('format=jsonv2');
    expect(noms[0]).toContain('extratags=1');
    expect(noms[0]).toContain('limit=3');
    expect(decodeURIComponent(noms[1] ?? '')).toContain('q=Blue Mosque, Türkiye');
    expect(d?.resolved).toBe(true);
    expect(d?.coords?.lat).toBeCloseTo(41.0053843);
    expect(d?.countryCode).toBe('TR');
    expect(d?.category).toBe('culture');
    expect(d?.hours?.[3]).toEqual([{ open: 540, close: 1140 }]);
    expect(d?.address).toContain('Istanbul');
    expect(d?.matchConfidence).toBeGreaterThan(0.7);
    expect(d?.placeId).toBe('osm:relation/18055570');
  });

  it('returns resolved:false with null coords when nothing is found', async () => {
    const f: typeof fetch = async () => json([]);
    const d = await mk(f).details({ name: 'Nowhere Place Qzxv' });
    expect(d?.resolved).toBe(false);
    expect(d?.coords).toBeNull();
    expect(d?.name).toBe('Nowhere Place Qzxv');
  });

  it('rejects a hit whose name does not resemble the query', async () => {
    const f: typeof fetch = async () => json([{ ...hit, name: 'Burger King', namedetails: {}, display_name: 'Burger King, Somewhere' }]);
    const d = await mk(f).details({ name: 'Blue Mosque' });
    expect(d?.resolved).toBe(false);
  });

  it('handles non-Latin names', async () => {
    const f: typeof fetch = async () =>
      json([{ ...hit, name: 'مسجد السلطان أحمد', namedetails: { name: 'مسجد السلطان أحمد' }, display_name: 'مسجد السلطان أحمد, إسطنبول' }]);
    const d = await mk(f).details({ name: 'مسجد السلطان أحمد' });
    expect(d?.resolved).toBe(true);
  });

  it('shares the Nominatim 1 req/s queue (spacing applies)', async () => {
    setGeocodeSpacing(60);
    const times: number[] = [];
    const f: typeof fetch = async () => {
      times.push(Date.now());
      return json([]);
    };
    await mk(f).detailsBatch([{ name: 'Aaa Place' }, { name: 'Bbb Place' }]);
    expect(times).toHaveLength(2);
    expect((times[1] ?? 0) - (times[0] ?? 0)).toBeGreaterThanOrEqual(55);
  });
});

describe('nearby', () => {
  const C = { lat: 48.8584, lng: 2.2945 };
  const el = (id: number, tags: Record<string, string>, dLat = 0, dLng = 0): OsmElement => ({ type: 'node', id, lat: C.lat + dLat, lon: C.lng + dLng, tags });
  const ELEMENTS: OsmElement[] = [
    el(1, { name: 'Tour Eiffel', 'name:en': 'Eiffel Tower', tourism: 'attraction', man_made: 'tower', wikidata: 'Q243', wikipedia: 'fr:Tour Eiffel', opening_hours: 'Mo-Su 09:00-23:00', 'name:de': 'Eiffelturm', 'name:es': 'Torre Eiffel' }),
    el(2, { name: 'Café Mini', amenity: 'cafe', opening_hours: 'Mo-Su 07:00-18:00' }, 0.001),
    el(3, { name: 'Bar du Soir', amenity: 'bar', opening_hours: 'Mo-Su 18:00-02:00' }, 0.001, 0.001),
    el(4, { name: 'Café Mini', amenity: 'cafe' }, 0.00105, 0.00005), // duplicate within 50 m, fewer tags
    el(5, { name: 'Café Mini', amenity: 'cafe' }, 0.003), // same name, > 50 m: kept
    el(6, { name: 'Jardin', leisure: 'park' }, -0.001),
    el(7, { name: 'Old Boundary Stone', historic: 'boundary_stone' }, 0.0005),
    el(8, { amenity: 'cafe' }, 0.0005), // unnamed
    el(9, { name: 'Gare', railway: 'station' }, -0.002),
    el(10, { name: 'Closed Down Shop', shop: 'clothes', disused: 'yes' }),
  ];
  const run = (q: Partial<Parameters<OsmPlacesProvider['nearby']>[0]> = {}, els = ELEMENTS) => {
    const queries: string[] = [];
    const f: typeof fetch = async (_i, init) => {
      queries.push(queryOf(init));
      return overpassBody(els);
    };
    return { queries, promise: mk(f).nearby({ ...C, radiusM: 1500, ...q }) };
  };

  it('maps, dedupes, drops noise/unnamed and sorts by popularity', async () => {
    const { queries, promise } = run();
    const res = await promise;
    expect(queries[0]).toContain('[out:json]');
    expect(queries[0]).toContain('nwr(around:1500,48.8584,2.2945)["name"]');
    expect(res.map((p) => p.name)).toEqual(['Tour Eiffel', 'Café Mini', 'Bar du Soir', 'Jardin', 'Gare', 'Café Mini']);
    expect(res[0]?.category).toBe('viewpoint');
    expect(res.filter((p) => p.name === 'Café Mini')).toHaveLength(2);
    expect(res.every((p) => p.rating === null && p.ratingCount === null && p.priceLevel === null)).toBe(true);
    expect(res.every((p) => p.name !== 'Old Boundary Stone' && p.name !== 'Closed Down Shop')).toBe(true);
    expect(res.every((p) => p.source === 'osm' && typeof p.popularity === 'number')).toBe(true);
    const popularity = res.map((p) => p.popularity ?? 0);
    expect(popularity).toEqual([...popularity].sort((a, b) => b - a));
  });

  it('keeps the richer duplicate', async () => {
    const res = await run().promise;
    const near = res.filter((p) => p.name === 'Café Mini' && p.coords && Math.abs(p.coords.lat - C.lat) < 0.002);
    expect(near).toHaveLength(1);
    expect(near[0]?.placeId).toBe('osm:node/2');
  });

  it('filters by category', async () => {
    const { queries, promise } = run({ categories: ['cafe'] });
    const res = await promise;
    expect(res.every((p) => p.category === 'cafe')).toBe(true);
    expect(queries[0]).not.toContain('"railway"');
    expect(queries[0]).toContain('"amenity"~"^(cafe|ice_cream)$"');
  });

  it('openAfter21 uses parsed hours (incl. past midnight)', async () => {
    const res = await run({ openAfter21: true }).promise;
    expect(res.map((p) => p.name).sort()).toEqual(['Bar du Soir', 'Tour Eiffel'].sort());
  });

  it('applies limit and ignores rating/price filters', async () => {
    const res = await run({ limit: 2, minRating: 4.8, minRatings: 5000, maxPrice: 0 }).promise;
    expect(res).toHaveLength(2);
    expect(res[0]?.name).toBe('Tour Eiffel');
  });

  it('caches for 24 h', async () => {
    const cache = new MemoryCache();
    let n = 0;
    const f: typeof fetch = async () => (n++, overpassBody(ELEMENTS));
    const p = new OsmPlacesProvider({ fetch: f, cache, gapMs: 0, sleep: async () => undefined });
    await p.nearby({ ...C, radiusM: 1500 });
    await p.nearby({ ...C, radiusM: 1500 });
    expect(n).toBe(1);
    expect([...cache.ttls.values()]).toContain(24 * 3600);
  });

  it('only "other" requested -> empty without a request', async () => {
    const { queries, promise } = run({ categories: ['other'] });
    expect(await promise).toEqual([]);
    expect(queries).toHaveLength(0);
  });
});

describe('popularity formula', () => {
  it('documented weights', () => {
    expect(popularityFromTags({})).toBe(0);
    expect(popularityFromTags({ wikidata: 'Q1' })).toBe(25);
    expect(popularityFromTags({ wikidata: 'Q1', wikipedia: 'en:X' })).toBe(45);
    expect(popularityFromTags({ tourism: 'attraction', heritage: '2', stars: '5', website: 'x', opening_hours: 'x', image: 'x' })).toBe(15 + 10 + 10 + 5 + 5 + 5);
    expect(popularityFromTags({ 'name:en': 'a', 'name:fr': 'b', 'name:de': 'c', 'name:etymology': 'z' })).toBe(3);
    const many: Record<string, string> = { wikidata: 'Q', wikipedia: 'x', tourism: 'attraction', heritage: '1', website: 'x' };
    for (let i = 0; i < 30; i++) many[`name:a${String.fromCharCode(97 + (i % 26))}`] = 'x';
    expect(popularityFromTags(many)).toBeLessThanOrEqual(100);
  });
});

describe('overpass client', () => {
  const MIRRORS = ['https://a.test/api', 'https://b.test/api', 'https://c.test/api'];
  const mkClient = (f: typeof fetch, cache = new MemoryCache()) =>
    new OverpassClient({ fetch: f, cache, mirrors: MIRRORS, gapMs: 0, backoffMs: 0, sleep: async () => undefined });

  it('rotates to the next mirror on 429 / 504 / network error / HTML-200', async () => {
    const hosts: string[] = [];
    const f: typeof fetch = async (input) => {
      const host = new URL(String(input)).host;
      hosts.push(host);
      if (host === 'a.test') return new Response('slow down', { status: 429 });
      if (host === 'b.test') throw new TypeError('network');
      return overpassBody([{ type: 'node', id: 1, lat: 0, lon: 0 }]);
    };
    const els = await mkClient(f).query('node(1);out;', 100);
    expect(els).toHaveLength(1);
    expect(hosts).toEqual(['a.test', 'b.test', 'c.test']);

    const f2: typeof fetch = async (input) =>
      new URL(String(input)).host === 'a.test'
        ? new Response('<html>runtime error</html>', { status: 200 })
        : new URL(String(input)).host === 'b.test'
          ? new Response('', { status: 504 })
          : overpassBody([]);
    expect(await mkClient(f2).query('node(2);out;', 100)).toEqual([]);
  });

  it('remembers a failing mirror and prefers healthy ones next time', async () => {
    const hosts: string[] = [];
    const f: typeof fetch = async (input) => {
      const host = new URL(String(input)).host;
      hosts.push(host);
      return host === 'a.test' ? new Response('', { status: 429 }) : overpassBody([]);
    };
    const c = mkClient(f);
    await c.query('node(1);out;', 10);
    await c.query('node(2);out;', 10);
    expect(hosts).toEqual(['a.test', 'b.test', 'b.test']);
  });

  it('throws ProviderError(502) after every mirror failed, without echoing bodies', async () => {
    const f: typeof fetch = async () => new Response('secret-ish', { status: 429 });
    const err = await mkClient(f)
      .query('node(1);out;', 10)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect((err as ProviderError).status).toBe(502);
    expect(String((err as Error).message)).not.toContain('secret');
  });

  it('a 400 is a bug in the query, not a reason to hammer mirrors', async () => {
    let n = 0;
    const f: typeof fetch = async () => (n++, new Response('bad', { status: 400 }));
    await expect(mkClient(f).query('garbage', 10)).rejects.toMatchObject({ code: 'bad_request' });
    expect(n).toBe(1);
  });

  it('caches by normalised query and dedupes in-flight requests', async () => {
    let n = 0;
    const f: typeof fetch = async () => {
      n++;
      await new Promise((r) => setTimeout(r, 10));
      return overpassBody([{ type: 'node', id: 1, lat: 0, lon: 0 }]);
    };
    const cache = new MemoryCache();
    const c = mkClient(f, cache);
    const [a, b] = await Promise.all([c.query('node(1);  out;', 5), c.query(' node(1); out; ', 5)]);
    expect(a).toEqual(b);
    expect(n).toBe(1);
    await c.query('node(1); out;', 5);
    expect(n).toBe(1);
    const c2 = mkClient(f, cache); // fresh client, same cache
    await c2.query('node(1); out;', 5);
    expect(n).toBe(1);
  });

  it('serialises requests per mirror with a minimum gap', async () => {
    let active = 0;
    let maxActive = 0;
    const starts: number[] = [];
    const f: typeof fetch = async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      starts.push(Date.now());
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return overpassBody([]);
    };
    const c = new OverpassClient({ fetch: f, cache: new MemoryCache(), mirrors: ['https://a.test/x'], gapMs: 40 });
    await Promise.all([c.query('node(1);out;', 5), c.query('node(2);out;', 5), c.query('node(3);out;', 5)]);
    expect(maxActive).toBe(1);
    expect((starts[2] ?? 0) - (starts[0] ?? 0)).toBeGreaterThanOrEqual(70);
  });

  it('sends a form POST with [out:json] prepended', async () => {
    let seen: RequestInit | undefined;
    const f: typeof fetch = async (_i, init) => ((seen = init), overpassBody([]));
    await mkClient(f).query('node(1);out;', 5);
    expect(seen?.method).toBe('POST');
    expect(queryOf(seen)).toBe('[out:json][timeout:20];node(1);out;');
  });
});

describe('detailsBatch', () => {
  const ref = (i: number, dLat = 0) => ({ name: `Place ${String.fromCharCode(65 + (i % 26))}${i}`, lat: 52.52 + dLat + i * 0.0003, lng: 13.405 });

  it('groups nearby refs into one Overpass query per ~1 km cell and keeps order', async () => {
    const queries: string[] = [];
    const f: typeof fetch = async (_i, init) => {
      queries.push(queryOf(init));
      return overpassBody([]);
    };
    const refs = [ref(0), ref(1), ref(2), ref(3), ref(4), ref(5), { name: 'Far Away', lat: 40.7, lng: -74 }];
    const progress: number[] = [];
    const out = await mk(f).detailsBatch(refs, { onProgress: (d) => progress.push(d) });
    // pass 1 (120 m) + pass 2 (400 m) for the Berlin cell, same for NYC
    expect(queries.filter((q) => q.includes('around:120'))).toHaveLength(2);
    const berlin = queries.find((q) => q.includes('52.52'));
    expect((berlin?.match(/around:120/g) ?? []).length).toBe(6);
    expect(out.map((p) => p?.name)).toEqual(refs.map((r) => r.name));
    expect(progress.at(-1)).toBe(7);
    expect(progress).toEqual([...progress].sort((a, b) => a - b));
  });

  it('caps at 25 refs per query', async () => {
    const queries: string[] = [];
    const f: typeof fetch = async (_i, init) => {
      queries.push(queryOf(init));
      return overpassBody([]);
    };
    const refs = Array.from({ length: 30 }, (_, i) => ({ name: `P${i}`, lat: 10 + i * 0.00005, lng: 10 }));
    await mk(f).detailsBatch(refs);
    const first = queries.filter((q) => q.includes('around:120'));
    expect(first).toHaveLength(2);
    expect((first[0]?.match(/around:120/g) ?? []).length).toBe(25);
    expect((first[1]?.match(/around:120/g) ?? []).length).toBe(5);
  });

  it('matches each ref against its own neighbourhood within a shared query', async () => {
    const els: OsmElement[] = [
      { type: 'node', id: 11, lat: 52.52, lon: 13.405, tags: { name: 'Alpha Cafe', amenity: 'cafe', opening_hours: 'Mo-Su 08:00-12:00' } },
      { type: 'node', id: 12, lat: 52.5215, lon: 13.405, tags: { name: 'Beta Museum', tourism: 'museum' } },
    ];
    const f: typeof fetch = async () => overpassBody(els);
    const out = await mk(f).detailsBatch([
      { name: 'Alpha Café', lat: 52.52, lng: 13.405 },
      { name: 'Beta Museum', lat: 52.5215, lng: 13.405 },
    ]);
    expect(out[0]?.placeId).toBe('osm:node/11');
    expect(out[1]?.placeId).toBe('osm:node/12');
  });

  it('honours AbortSignal and fails only when everything failed', async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(mk(overpassFetch([])).detailsBatch([ref(0)], { signal: ac.signal })).rejects.toMatchObject({ code: 'aborted' });
  });

  it('resolves a mix of coordinate and name-only refs', async () => {
    const f: typeof fetch = async (input) => (String(input).includes('nominatim') ? json([]) : overpassBody([]));
    const out = await mk(f).detailsBatch([{ name: 'A', lat: 1, lng: 1 }, { name: 'Only Name' }, {}]);
    expect(out[0]?.resolved).toBe(true);
    expect(out[1]?.resolved).toBe(false);
    expect(out[2]).toBeNull();
  });
});

describe('photos + capabilities', () => {
  it('uses Commons files named by tags without a network call', async () => {
    const f: typeof fetch = async () => overpassBody([{ type: 'node', id: 5, lat: 1, lon: 1, tags: { name: 'Tagged Spot', tourism: 'viewpoint', wikimedia_commons: 'File:Some Spot.jpg' } }]);
    const res = await mk(f).nearby({ lat: 1, lng: 1, radiusM: 500 });
    expect(res[0]?.photos).toEqual(['https://commons.wikimedia.org/wiki/Special:FilePath/Some_Spot.jpg?width=800']);
    expect(res[0]?.photoCredits).toEqual(['https://commons.wikimedia.org/wiki/File:Some_Spot.jpg']);
  });

  it('commonsFromTags understands image URLs', () => {
    expect(commonsFromTags({ image: 'https://commons.wikimedia.org/wiki/File:A_b.jpg' })).toBe('File:A_b.jpg');
    expect(commonsFromTags({ image: 'https://upload.wikimedia.org/wikipedia/commons/a/ab/Foo_bar.jpg' })).toBe('File:Foo_bar.jpg');
    expect(commonsFromTags({ image: 'https://example.com/x.jpg' })).toBeUndefined();
    expect(commonsFromTags({ wikimedia_commons: 'Category:Foo' })).toBe('Category:Foo');
  });

  it('falls back to the Wikipedia page image and skips non-Commons thumbs', async () => {
    const f: typeof fetch = async (input) => {
      const u = String(input);
      if (u.includes('/interpreter')) return overpassBody([{ type: 'node', id: 6, lat: 1, lon: 1, tags: { name: 'Wiki Place', tourism: 'museum', wikipedia: 'en:Wiki Place' } }]);
      if (u.includes('rest_v1/page/summary')) return json({ thumbnail: { source: 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Wiki_Place.jpg/320px-Wiki_Place.jpg' } });
      return new Response('', { status: 404 });
    };
    const d = await mk(f).details({ name: 'Wiki Place', lat: 1, lng: 1 });
    expect(d?.photos).toEqual(['https://commons.wikimedia.org/wiki/Special:FilePath/Wiki_Place.jpg?width=800']);
  });

  it('no photo -> empty array, and failed lookups are not cached', async () => {
    let failing = true;
    const cache = new MemoryCache();
    const f: typeof fetch = async (input) => {
      const u = String(input);
      if (u.includes('/interpreter')) return overpassBody([{ type: 'node', id: 7, lat: 1, lon: 1, tags: { name: 'Plain Place', tourism: 'museum', wikidata: 'Q1' } }]);
      if (failing) throw new TypeError('offline');
      return json({ claims: { P18: [{ mainsnak: { datavalue: { value: 'Late.jpg' } } }] } });
    };
    const p = new OsmPlacesProvider({ fetch: f, cache, gapMs: 0, sleep: async () => undefined });
    expect((await p.details({ name: 'Plain Place', lat: 1, lng: 1 }))?.photos).toEqual([]);
    failing = false;
    expect((await p.details({ name: 'Plain Place', lat: 1, lng: 1 }))?.photos).toHaveLength(1);
  });

  it('photoUrl re-sizes Commons URLs; capabilities are declared on all providers', () => {
    const p = mk(overpassFetch([]));
    expect(p.photoUrl('https://commons.wikimedia.org/wiki/Special:FilePath/A.jpg?width=800', 320)).toBe(
      'https://commons.wikimedia.org/wiki/Special:FilePath/A.jpg?width=320',
    );
    expect(resizePhotoUrl('https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/A.jpg/800px-A.jpg', 200)).toBe(
      'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/A.jpg/200px-A.jpg',
    );
    expect(p.capabilities).toEqual({ ratings: false, price: false, popularTimes: false, photos: true });
    expect(p.mock).toBe(false);
    const m = new MockPlacesProvider();
    expect(m.capabilities).toEqual({ ratings: true, price: true, popularTimes: true, photos: true });
    expect(m.photoUrl('mock-food-00000000-0', 100)).toMatch(/^data:image\/svg\+xml/);
    expect(new GooglePlacesProvider({ apiKey: 'x' }).capabilities.ratings).toBe(true);
  });
});
