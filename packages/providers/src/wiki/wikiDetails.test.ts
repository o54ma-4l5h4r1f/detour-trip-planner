import { beforeEach, describe, expect, it } from 'vitest';
import { MemoryCache } from '../core';
import { setGeocodeSpacing } from '../geocode';
import { CompositePlacesProvider } from '../places/composite';
import type { PlaceDetails, PlaceRef } from '../places/types';
import { acceptReverse, clusterPoints, languagesFor, parseItems, pickWikiMatch, wikiDetailsBatch, wikiNameScore, type DetailsUpdate, type WikiDetailsDeps } from './wikiDetails';
import type { NominatimHit } from './nominatimNearby';

beforeEach(() => setGeocodeSpacing(0));

// ───────────── hand-written fixtures: world-famous landmarks (Istanbul) and invented cafes ─────────────

const HS = { lat: 41.00859, lng: 28.98 }; // Hagia Sophia
const TK = { lat: 41.01166, lng: 28.98333 }; // Topkapi Palace
const HI = { lat: 41.01156, lng: 28.98152 }; // Hagia Irene (inside the Topkapi grounds, ~150 m away)
const near = (c: { lat: number; lng: number }, dNorthM: number, dEastM = 0) => ({ lat: c.lat + dNorthM / 111_320, lng: c.lng + dEastM / (111_320 * Math.cos((c.lat * Math.PI) / 180)) });

interface Row {
  q: string;
  at: { lat: number; lng: number };
  links: number;
  cls: string[];
  labels: string[];
  img?: string;
  cat?: string;
  site?: string;
}
const ITEMS: Row[] = [
  { q: 'Q12506', at: HS, links: 100, cls: ['Q32815'], labels: ['Hagia Sophia', 'Ayasofya', 'آيا صوفيا'], img: 'http://commons.wikimedia.org/wiki/Special:FilePath/Hagia%20Sophia%20Mars%202013.jpg', cat: 'Hagia Sophia', site: 'https://muze.example.test/ayasofya' },
  { q: 'Q170495', at: TK, links: 79, cls: ['Q16560'], labels: ['Topkapı Palace', 'Topkapı Sarayı'], img: 'http://commons.wikimedia.org/wiki/Special:FilePath/Topkapi%20Palace.JPG', cat: 'Topkapı Palace' },
  { q: 'Q736676', at: HI, links: 39, cls: ['Q16970'], labels: ['Hagia Irene', 'Aya İrini'] },
  { q: 'Q9999001', at: near(HS, 60, 60), links: 12, cls: ['Q32815'], labels: ['Blue Mosque'] }, // alias "Sultan Ahmed Mosque" only in the entities API
];
const FOUNTAIN: Row = { q: 'Q555', at: near(TK, 100, 50), links: 3, cls: ['Q483453'], labels: ['Sultan Test Fountain'] };
const ALIASES: Record<string, { en?: string[]; tr?: string[] }> = { Q9999001: { en: ['Sultan Ahmed Mosque'] } };

const binding = (r: Row, withLoc = true): Record<string, { value: string }>[] => {
  const rows: Record<string, { value: string }>[] = [];
  for (const cls of r.cls)
    for (const lab of r.labels.length ? r.labels : [undefined]) {
      const b: Record<string, { value: string }> = { item: { value: `http://www.wikidata.org/entity/${r.q}` }, links: { value: String(r.links) }, cls: { value: `http://www.wikidata.org/entity/${cls}` } };
      if (withLoc) b.loc = { value: `Point(${r.at.lng} ${r.at.lat})` };
      if (lab) b.lab = { value: lab };
      if (r.img) b.img = { value: r.img };
      if (r.cat) b.cat = { value: r.cat };
      if (r.site) b.site = { value: r.site };
      rows.push(b);
    }
  return rows;
};

interface World {
  items: Row[];
  /** Wikipedia GeoSearch pages by language. */
  wp?: Record<string, unknown[]>;
  /** Nominatim reverse answers by rounded lat (first match whose centre is within 40 m). */
  reverse?: { at: { lat: number; lng: number }; hit: NominatimHit }[];
  /** Nominatim name-search answers (any request inside the box of the ref). */
  search?: { at: { lat: number; lng: number }; hits: NominatimHit[] }[];
  sparqlStatus?: number;
  gallery?: string[];
  /** Extra Wikidata items returned for VALUES queries (by qid). */
  byId?: Row[];
}
function mockFetch(w: World) {
  const log: { kind: 'sparql' | 'values' | 'entities' | 'wp' | 'reverse' | 'search' | 'commons'; url: string; ua?: string | undefined }[] = [];
  const j = (x: unknown): Response => new Response(JSON.stringify(x), { status: 200 });
  const f = (async (input: string, init?: RequestInit) => {
    const url = String(input);
    const u = new URL(url);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    if (init?.signal?.aborted) throw new DOMException('aborted', 'AbortError');
    if (u.host === 'query.wikidata.org') {
      const query = u.searchParams.get('query') ?? '';
      const isValues = query.includes('VALUES');
      log.push({ kind: isValues ? 'values' : 'sparql', url });
      if (w.sparqlStatus) return new Response('x', { status: w.sparqlStatus });
      if (isValues) {
        const ids = [...query.matchAll(/wd:(Q\d+)/g)].map((m) => m[1]);
        return j({ results: { bindings: [...w.items, ...(w.byId ?? [])].filter((r) => ids.includes(r.q)).flatMap((r) => binding(r, false)) } });
      }
      const m = /Point\(([-\d.]+) ([-\d.]+)\)"\^\^geo:wktLiteral ; wikibase:radius "([\d.]+)"/.exec(query);
      const [lng, lat, rKm] = [Number(m?.[1]), Number(m?.[2]), Number(m?.[3])];
      const d = (r: Row): number => Math.hypot((r.at.lat - lat) * 111_320, (r.at.lng - lng) * 111_320 * Math.cos((lat * Math.PI) / 180));
      return j({ results: { bindings: w.items.filter((r) => d(r) <= rKm * 1000).flatMap((r) => binding(r)) } });
    }
    if (u.host === 'www.wikidata.org') {
      log.push({ kind: 'entities', url });
      const ids = (u.searchParams.get('ids') ?? '').split('|');
      const entities: Record<string, unknown> = {};
      for (const id of ids) {
        const r = [...w.items, ...(w.byId ?? [])].find((x) => x.q === id);
        entities[id] = {
          labels: Object.fromEntries((r?.labels ?? []).map((l, i) => [i === 0 ? 'en' : `x${i}`, { value: l }])),
          aliases: Object.fromEntries(Object.entries(ALIASES[id] ?? {}).map(([k, v]) => [k, (v ?? []).map((value) => ({ value }))])),
          sitelinks: r ? { enwiki: { title: r.labels[0] ?? id } } : {},
        };
      }
      return j({ entities });
    }
    if (u.host.endsWith('.wikipedia.org')) {
      const lang = u.host.split('.')[0] ?? 'en';
      log.push({ kind: 'wp', url });
      return j({ query: { pages: w.wp?.[lang] ?? [] } });
    }
    if (u.host === 'nominatim.openstreetmap.org' && u.pathname === '/search') {
      log.push({ kind: 'search', url, ua: headers['User-Agent'] });
      const [west, north, east, south] = (u.searchParams.get('viewbox') ?? '0,0,0,0').split(',').map(Number) as [number, number, number, number];
      const hit = w.search?.find((x) => x.at.lng >= west && x.at.lng <= east && x.at.lat <= north && x.at.lat >= south);
      return j(hit?.hits ?? []);
    }
    if (u.host === 'nominatim.openstreetmap.org') {
      log.push({ kind: 'reverse', url, ua: headers['User-Agent'] });
      const lat = Number(u.searchParams.get('lat'));
      const lon = Number(u.searchParams.get('lon'));
      const hit = w.reverse?.find((r) => Math.hypot((r.at.lat - lat) * 111_320, (r.at.lng - lon) * 111_320) < 40)?.hit;
      return j(hit ?? { error: 'Unable to geocode' });
    }
    if (u.host === 'commons.wikimedia.org') {
      log.push({ kind: 'commons', url });
      return j({ query: { categorymembers: (w.gallery ?? []).map((title) => ({ title })) } });
    }
    return new Response('?', { status: 404 });
  }) as unknown as typeof fetch;
  return { f, log, count: (k: (typeof log)[number]['kind']) => log.filter((l) => l.kind === k).length };
}
const deps = (f: typeof fetch, cache = new MemoryCache()): WikiDetailsDeps => ({ fetch: f, cache, userAgent: 'test-agent/1' });

const ref = (name: string, c: { lat: number; lng: number }, extra: Partial<PlaceRef> = {}): PlaceRef => ({ name, lat: c.lat, lng: c.lng, ...extra });

// ───────────── name matching ─────────────

describe('wikiNameScore / pickWikiMatch', () => {
  it('token subsets, diacritics and Google-style decorations match; different landmarks do not', () => {
    expect(wikiNameScore('Hagia Sophia Grand Mosque', ['Hagia Sophia'])).toBeGreaterThanOrEqual(0.8);
    expect(wikiNameScore('Topkapi Palace Museum', ['Topkapı Palace'])).toBeGreaterThanOrEqual(0.8);
    expect(wikiNameScore('Galata Tower - Istanbul', ['Galata Tower'])).toBeGreaterThanOrEqual(0.9);
    expect(wikiNameScore('Hagia Irene Museum', ['Hagia Sophia'])).toBeLessThan(0.6);
    expect(wikiNameScore('Blue Mosque', ['Hagia Sophia'])).toBeLessThan(0.4);
    expect(wikiNameScore('Palace Hotel', ['Topkapı Palace'])).toBeLessThan(0.6);
  });
  it('transliteration variants and Arabic spelling variants', () => {
    expect(wikiNameScore('Mohammed Ali Mosque', ['Muhammad Ali Mosque'])).toBeGreaterThanOrEqual(0.9);
    expect(wikiNameScore('جامع آيا صوفيا الكبير', ['آيا صوفيا'])).toBeGreaterThanOrEqual(0.8);
    expect(wikiNameScore('مسجد أحمد بن طولون', ['مسجد احمد بن طولون'])).toBe(1); // hamza on alef
    expect(wikiNameScore('Ayasofya Camii', ['Ayasofya'])).toBeGreaterThanOrEqual(0.8);
  });
  it('distance matters: closer is better, beyond 400 m is never a match', () => {
    const get = (c: { n: string; at: { lat: number; lng: number } }) => ({ names: [c.n], coords: c.at });
    const here = { lat: 41, lng: 29 };
    const close = pickWikiMatch('Hagia Sophia Museum', here, [{ n: 'Hagia Sophia', at: near(here, 20) }], get);
    const edge = pickWikiMatch('Hagia Sophia Museum', here, [{ n: 'Hagia Sophia', at: near(here, 350) }], get);
    expect(close?.item.n).toBe('Hagia Sophia');
    expect(edge?.score).toBeLessThan(close?.score ?? 0); // proximity is part of the score
    expect(pickWikiMatch('Sultan Cafe', here, [{ n: 'Hagia Sophia', at: near(here, 0) }], get)).toBeNull();
    expect(pickWikiMatch('Hagia Sophia', here, [{ n: 'Hagia Sophia', at: near(here, 900) }], get)).toBeNull(); // beyond 400 m
  });
});

describe('helpers', () => {
  it('languagesFor: English first, country language, script language', () => {
    expect(languagesFor({ name: 'Topkapi', countryCode: 'TR' })).toEqual(['en', 'tr']);
    expect(languagesFor({ name: 'Something' })).toEqual(['en']);
    expect(languagesFor({ name: 'آيا صوفيا', countryCode: 'tr' })).toEqual(['en', 'tr', 'ar', 'fa']);
    expect(languagesFor({ name: '東京タワー' })).toEqual(['en', 'ja', 'zh']);
  });
  it('clusterPoints groups points within ~1.2 km of a seed and caps cluster size', () => {
    const pts = [HS, near(HS, 300), near(HS, 600), near(HS, 5000), near(HS, 5100)];
    expect(clusterPoints(pts).map((c) => c.length)).toEqual([3, 2]);
    expect(clusterPoints(Array.from({ length: 30 }, () => HS), 1.2, 12).map((c) => c.length)).toEqual([12, 12, 6]);
  });
  it('parseItems folds the SPARQL cross product into one item per QID', () => {
    const its = parseItems({ results: { bindings: binding(ITEMS[0] as Row) } });
    expect(its).toHaveLength(1);
    expect(its[0]).toMatchObject({ qid: 'Q12506', links: 100, classes: ['Q32815'], commons: 'Category:Hagia Sophia' });
    expect(its[0]?.labels).toEqual(['Hagia Sophia', 'Ayasofya', 'آيا صوفيا']);
  });
});

// ───────────── the batch ─────────────

describe('wikiDetailsBatch: Wikidata SPARQL (one query per cluster)', () => {
  it('matches several saved places with ONE SPARQL query and builds photos, credits, category, website, ids; hours stay unknown', async () => {
    const m = mockFetch({ items: ITEMS });
    const r = await wikiDetailsBatch(deps(m.f), [ref('Hagia Sophia Grand Mosque', near(HS, 15), { countryCode: 'TR' }), ref('Topkapi Palace Museum', near(TK, -20), { countryCode: 'TR' })]);
    expect(m.count('sparql')).toBe(1);
    expect(m.count('wp')).toBe(0);
    expect(m.count('reverse')).toBe(0);
    const [ayasofya, topkapi] = r.places as PlaceDetails[];
    expect(ayasofya).toMatchObject({
      source: 'wikidata',
      wikidata: 'Q12506',
      placeId: 'wd:Q12506',
      name: 'Hagia Sophia Grand Mosque', // the saved name is kept
      category: 'culture',
      website: 'https://muze.example.test/ayasofya',
      commons: 'Category:Hagia Sophia',
      wikipedia: 'en:Hagia Sophia',
      hours: null,
      resolved: true,
    });
    expect(ayasofya?.photos).toEqual(['https://commons.wikimedia.org/wiki/Special:FilePath/Hagia_Sophia_Mars_2013.jpg?width=800']);
    expect(ayasofya?.photoCredits).toEqual(['https://commons.wikimedia.org/wiki/File:Hagia_Sophia_Mars_2013.jpg']);
    expect(ayasofya?.matchConfidence).toBeGreaterThanOrEqual(0.6);
    expect(ayasofya?.visitMinutes).toBeGreaterThan(0);
    expect(ayasofya?.popularity).toBeGreaterThan(60);
    expect(ayasofya?.coords).toEqual(HS);
    expect(topkapi).toMatchObject({ source: 'wikidata', wikidata: 'Q170495', category: 'culture' });
    expect(topkapi?.providerTypes.join()).toContain('palace');
    expect(r.reports[0]).toMatchObject({ source: 'wikidata' });
    expect(r.reports[0]?.tried).toEqual(['wikidata-sparql', 'wikidata-entities']);
    expect(r.requests.sparql).toBe(1);
  });

  it('refs far apart are separate clusters (one query each); the photo width is configurable', async () => {
    const paris = { lat: 48.8606, lng: 2.3376 };
    const m = mockFetch({ items: [...ITEMS, { q: 'Q19675', at: paris, links: 200, cls: ['Q33506'], labels: ['Louvre Museum'], img: 'http://commons.wikimedia.org/wiki/Special:FilePath/Louvre.jpg' }] });
    const r = await wikiDetailsBatch(deps(m.f), [ref('Hagia Sophia', HS), ref('Louvre Museum', paris, { countryCode: 'FR' })], { width: 400 });
    expect(m.count('sparql')).toBe(2);
    expect(r.places[0]?.photos[0]).toContain('width=400');
    expect(r.places[1]?.wikidata).toBe('Q19675');
  });

  it('Arabic saved name matches through the Arabic label', async () => {
    const m = mockFetch({ items: ITEMS });
    const r = await wikiDetailsBatch(deps(m.f), [ref('جامع آيا صوفيا الكبير', near(HS, 30))]);
    expect(r.places[0]).toMatchObject({ wikidata: 'Q12506', source: 'wikidata' });
    expect(decodeURIComponent(m.log.find((l) => l.kind === 'sparql')?.url ?? '')).toContain('"ar"');
  });

  it('local-script and transliterated names match through the local-language label', async () => {
    const m = mockFetch({ items: ITEMS });
    const r = await wikiDetailsBatch(deps(m.f), [ref('Ayasofya Camii', near(HS, 10), { countryCode: 'TR' }), ref('Topkapı Sarayı Müzesi', near(TK, 10), { countryCode: 'TR' })]);
    expect(r.places.map((p) => p?.wikidata)).toEqual(['Q12506', 'Q170495']);
  });

  it('a name that only matches an ALIAS is found by the entities round', async () => {
    const m = mockFetch({ items: ITEMS });
    const r = await wikiDetailsBatch(deps(m.f), [ref('Sultan Ahmed Mosque', near(HS, 100, 100))]);
    expect(r.places[0]).toMatchObject({ wikidata: 'Q9999001', source: 'wikidata' });
    expect(r.reports[0]?.tried).toEqual(['wikidata-sparql', 'wikidata-entities']);
    expect(m.count('entities')).toBe(1);
  });

  it('does NOT match a different nearby landmark (Hagia Irene is not Hagia Sophia, a cafe is not a mosque)', async () => {
    const m = mockFetch({
      items: ITEMS.slice(0, 2),
      wp: { en: [{ title: 'Hagia Sophia', coordinates: [{ lat: HS.lat, lon: HS.lng }], pageprops: { wikibase_item: 'Q12506' } }] },
      reverse: [{ at: near(HS, 80), hit: { osm_type: 'node', osm_id: 5, lat: String(near(HS, 80).lat), lon: String(near(HS, 80).lng), category: 'amenity', type: 'place_of_worship', name: 'Hagia Sophia' } }],
    });
    const r = await wikiDetailsBatch(deps(m.f), [ref('Hagia Irene Museum', near(HS, 80)), ref('Sultanahmet Corner Cafe', near(HS, 80))]);
    for (const p of r.places) expect(p).toMatchObject({ category: 'other', matchConfidence: 0, photos: [], hours: null });
    expect(r.places[0]?.wikidata).toBeUndefined();
    expect(r.reports[0]).toMatchObject({ source: 'none', confidence: 0 });
    expect(r.reports[0]?.tried).toEqual(['wikidata-sparql', 'wikidata-entities', 'wikipedia-geosearch', 'nominatim-reverse', 'nominatim-search']);
  });

  it('a failing SPARQL endpoint falls through to the Wikipedia path', async () => {
    const m = mockFetch({
      items: ITEMS,
      sparqlStatus: 502,
      wp: { en: [{ title: 'Hagia Sophia', coordinates: [{ lat: HS.lat, lon: HS.lng }], pageprops: { wikibase_item: 'Q12506' }, description: 'Mosque in Istanbul' }] },
    });
    const r = await wikiDetailsBatch(deps(m.f), [ref('Hagia Sophia Grand Mosque', near(HS, 25))]);
    expect(r.places[0]).toMatchObject({ source: 'wikipedia', wikipedia: 'en:Hagia Sophia', wikidata: 'Q12506' });
    expect(r.failed).toBeGreaterThan(0);
  });
});

describe('wikiDetailsBatch: Wikipedia GeoSearch fallback', () => {
  const topkapiPage = {
    title: 'Topkapı Palace',
    coordinates: [{ lat: TK.lat, lon: TK.lng }],
    thumbnail: { source: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ab/Topkapi_Palace_view.jpg/600px-Topkapi_Palace_view.jpg?utm_source=x' },
    description: 'Palace in Istanbul, Turkey',
    pageprops: { wikibase_item: 'Q170495' },
    redirects: [{ title: 'Topkapi Palace Museum' }, { title: 'Topkapi Sarayi' }],
  };
  it('matches by redirect title, uses the page image, then ONE VALUES query adds class / P18 / website by QID', async () => {
    // Wikidata around-query does not know the item (e.g. no P31 or no coordinates there), the VALUES lookup by id does
    const only = { ...(ITEMS[1] as Row), at: { lat: 0, lng: 0 } };
    const m = mockFetch({ items: [FOUNTAIN], byId: [only], wp: { en: [topkapiPage] } });
    const r = await wikiDetailsBatch(deps(m.f), [ref('Topkapi Palace Museum', near(TK, 40))]);
    const p = r.places[0] as PlaceDetails;
    expect(r.reports[0]?.tried).toEqual(['wikidata-sparql', 'wikidata-entities', 'wikipedia-geosearch', 'wikidata-id']);
    expect(p).toMatchObject({ source: 'wikipedia', wikipedia: 'en:Topkapı Palace', wikidata: 'Q170495', category: 'culture', hours: null });
    // P18 first, then the Wikipedia page image
    expect(p.photos).toEqual([
      'https://commons.wikimedia.org/wiki/Special:FilePath/Topkapi_Palace.JPG?width=800',
      'https://commons.wikimedia.org/wiki/Special:FilePath/Topkapi_Palace_view.jpg?width=800',
    ]);
    expect(p.photoCredits).toEqual(['https://commons.wikimedia.org/wiki/File:Topkapi_Palace.JPG', 'https://commons.wikimedia.org/wiki/File:Topkapi_Palace_view.jpg']);
    expect(m.count('values')).toBe(1);
    expect(m.count('reverse')).toBe(0);
  });

  it('local language is searched when English has no match; the country language comes from the ref', async () => {
    const galata = { lat: 41.0256, lng: 28.9744 };
    const m = mockFetch({ items: [{ ...FOUNTAIN, at: near(galata, 90) }], wp: { en: [], tr: [{ title: 'Galata Kulesi', coordinates: [{ lat: 41.0256, lon: 28.9744 }], description: 'Istanbul kulesi', pageprops: { wikibase_item: 'Q201' }, redirects: [{ title: 'Galata Kulesi (Istanbul)' }] }] } });
    const r = await wikiDetailsBatch(deps(m.f), [ref('Galata Kulesi', { lat: 41.0257, lng: 28.9745 }, { countryCode: 'TR' })]);
    expect(r.places[0]).toMatchObject({ source: 'wikipedia', wikipedia: 'tr:Galata Kulesi' });
    expect(m.log.filter((l) => l.kind === 'wp').map((l) => new URL(l.url).host)).toEqual(['en.wikipedia.org', 'tr.wikipedia.org']);
  });
});

describe('wikiDetailsBatch: Nominatim reverse', () => {
  const cafeAt = near(HS, 700, 700); // no Wikidata item nearby
  const cafeHit = (name: string, extra: Record<string, string> = {}): NominatimHit => ({
    osm_type: 'node',
    osm_id: 4242,
    lat: String(cafeAt.lat),
    lon: String(cafeAt.lng),
    category: 'amenity',
    type: 'cafe',
    name,
    namedetails: { name },
    address: { road: 'Test Sokak', house_number: '3', city: 'Istanbul', country_code: 'tr' },
    extratags: { opening_hours: 'Mo-Su 08:00-23:00', website: 'https://corner.example.test', phone: '+90 212 000 00 00', ...extra },
  });

  it('accepts an object whose name matches: category, hours (parsed), website, phone, address; user-agent sent', async () => {
    const m = mockFetch({ items: ITEMS, reverse: [{ at: cafeAt, hit: cafeHit('Corner Test Cafe') }] });
    const r = await wikiDetailsBatch(deps(m.f), [ref('Corner Test Cafe', near(cafeAt, 8))]);
    const p = r.places[0] as PlaceDetails;
    expect(p).toMatchObject({ source: 'osm', category: 'cafe', website: 'https://corner.example.test', phone: '+90 212 000 00 00', address: 'Test Sokak 3, Istanbul', placeId: 'osm:node/4242' });
    expect(p.hours?.[1]).toEqual([{ open: 480, close: 1380 }]);
    expect(p.matchConfidence).toBeGreaterThanOrEqual(0.6);
    expect(r.reports[0]?.tried).toEqual(['wikidata-sparql', 'nominatim-reverse']); // nothing known near it: Wikipedia is skipped
    expect(m.log.find((l) => l.kind === 'reverse')?.ua).toBe('test-agent/1');
    expect(m.log.find((l) => l.kind === 'reverse')?.url).toMatch(/zoom=18.*extratags=1.*namedetails=1/);
  });

  it('rejects an object whose name differs (the neighbouring shop), even when it is right there', async () => {
    const m = mockFetch({ items: ITEMS, reverse: [{ at: cafeAt, hit: cafeHit('Bright Pharmacy') }] });
    const r = await wikiDetailsBatch(deps(m.f), [ref('Corner Test Cafe', near(cafeAt, 8))]);
    expect(r.places[0]).toMatchObject({ matchConfidence: 0, category: 'other', hours: null });
    expect(r.reports[0]?.source).toBe('none');
  });

  it('when the reverse lookup walks past the place (dense street), a name search in a 300 m box finds it; same budget', async () => {
    const m = mockFetch({
      items: [FOUNTAIN].map((f) => ({ ...f, at: near(cafeAt, 60) })),
      reverse: [{ at: cafeAt, hit: cafeHit('Bright Pharmacy') }],
      search: [{ at: cafeAt, hits: [cafeHit('Bright Pharmacy'), cafeHit('Corner Test Cafe')] }],
    });
    const r = await wikiDetailsBatch(deps(m.f), [ref('Corner Test Cafe', near(cafeAt, 12))]);
    expect(r.places[0]).toMatchObject({ source: 'osm', category: 'cafe', placeId: 'osm:node/4242' });
    expect(r.reports[0]?.tried.slice(-2)).toEqual(['nominatim-reverse', 'nominatim-search']);
    expect(r.requests.nominatim).toBe(2);
    expect(decodeURIComponent(m.log.find((l) => l.kind === 'search')?.url ?? '')).toMatch(/q=Corner Test Cafe.*bounded=1|bounded=1.*q=Corner Test Cafe/);
    // maxNominatim: 1 = the reverse request only
    const m1 = mockFetch({ items: [], reverse: [{ at: cafeAt, hit: cafeHit('Bright Pharmacy') }] });
    await wikiDetailsBatch(deps(m1.f), [ref('Corner Test Cafe', near(cafeAt, 12))], { maxNominatim: 1 });
    expect(m1.count('reverse')).toBe(1);
    expect(m1.count('search')).toBe(0);
  });

  it('Wikipedia is not asked where Wikidata answered and knows nothing nearby (everyday places), and stops after a 429', async () => {
    const quiet = mockFetch({ items: [], wp: { en: [] } });
    await wikiDetailsBatch(deps(quiet.f), [ref('Invented Corner Shop', near(HS, 5000))], { maxNominatim: 0 });
    expect(quiet.count('wp')).toBe(0);
    const busy = mockFetch({ items: [FOUNTAIN] });
    const limited = (async (u: string, i?: RequestInit) => (new URL(u).host.endsWith('wikipedia.org') ? (busy.log.push({ kind: 'wp', url: u }), new Response('slow down', { status: 429 })) : busy.f(u, i))) as unknown as typeof fetch;
    const refs = Array.from({ length: 4 }, (_, i) => ref(`Invented Shop ${i}`, near(TK, 40 + i * 10)));
    await wikiDetailsBatch(deps(limited), refs, { maxNominatim: 0 });
    expect(busy.count('wp')).toBeLessThanOrEqual(2); // two in flight at most when the first 429 arrives
  });

  it('acceptReverse: name variants from namedetails count, a far-away object does not', () => {
    const base = cafeHit('Kahve Köşesi', {});
    base.namedetails = { name: 'Kahve Köşesi', 'name:en': 'Coffee Corner' };
    expect(acceptReverse({ name: 'Coffee Corner Istanbul', ...cafeAt }, base)).not.toBeNull();
    expect(acceptReverse({ name: 'Coffee Corner', ...near(cafeAt, 900) }, base)).toBeNull();
    expect(acceptReverse({ name: 'Coffee Corner', ...cafeAt }, { ...base, name: '', namedetails: null })).toBeNull();
    expect(acceptReverse({ name: 'x', ...cafeAt }, null)).toBeNull();
  });

  it('a Wikidata id in the OSM tags feeds the QID lookup: photo and class for a place that was not found by name', async () => {
    const m = mockFetch({
      items: [],
      byId: [{ q: 'Q777', at: cafeAt, links: 8, cls: ['Q16970'], labels: ['Test Church'], img: 'http://commons.wikimedia.org/wiki/Special:FilePath/Test%20Church.jpg' }],
      reverse: [{ at: cafeAt, hit: { osm_type: 'way', osm_id: 9, lat: String(cafeAt.lat), lon: String(cafeAt.lng), category: 'amenity', type: 'place_of_worship', name: 'Aziz Test Kilisesi', extratags: { wikidata: 'Q777' } } }],
    });
    const r = await wikiDetailsBatch(deps(m.f), [ref('Aziz Test Kilisesi', cafeAt)]);
    expect(r.places[0]).toMatchObject({ source: 'osm', wikidata: 'Q777', placeId: 'wd:Q777' });
    expect(r.places[0]?.photos).toEqual(['https://commons.wikimedia.org/wiki/Special:FilePath/Test_Church.jpg?width=800']);
    expect(r.reports[0]?.tried).toContain('wikidata-id');
  });

  it('maxNominatim limits the reverse requests (default 40); 0 disables the path', async () => {
    const refs = Array.from({ length: 5 }, (_, i) => ref(`Invented Shop ${i}`, near(cafeAt, 3000 + i * 3000)));
    const m = mockFetch({ items: [] });
    await wikiDetailsBatch(deps(m.f), refs, { maxNominatim: 2 });
    expect(m.count('reverse')).toBe(2);
    const m0 = mockFetch({ items: [] });
    const r0 = await wikiDetailsBatch(deps(m0.f), refs, { maxNominatim: 0 });
    expect(m0.count('reverse')).toBe(0);
    expect(r0.reports[0]?.tried).not.toContain('nominatim-reverse');
    const m40 = mockFetch({ items: [] });
    await wikiDetailsBatch(deps(m40.f), Array.from({ length: 45 }, (_, i) => ref(`Invented Shop ${i}`, near(cafeAt, 3000 * (i + 1)))));
    expect(m40.count('reverse')).toBe(40);
  });
});

describe('wikiDetailsBatch: gallery, streaming, cancellation, cache', () => {
  it('photos:true adds up to 4 gallery images from the Commons category with ONE request per place (no maps, no duplicates)', async () => {
    const m = mockFetch({ items: ITEMS, gallery: ['File:Hagia Sophia Mars 2013.jpg', 'File:Hagia Sophia interior.jpg', 'File:Hagia Sophia plan.jpg', 'File:Hagia Sophia dome.JPG', 'File:Hagia Sophia door.jpg', 'File:Hagia Sophia tower.jpg', 'File:Hagia Sophia clip.ogv'] });
    const r = await wikiDetailsBatch(deps(m.f), [ref('Hagia Sophia', HS)], { photos: true });
    expect(m.count('commons')).toBe(1);
    const p = r.places[0] as PlaceDetails;
    expect(p.photos).toHaveLength(5);
    expect(p.photos[0]).toContain('Hagia_Sophia_Mars_2013.jpg'); // P18 stays first
    expect(p.photos.filter((u) => u.includes('Mars_2013'))).toHaveLength(1);
    expect(p.photos.some((u) => /plan|\.ogv/.test(u))).toBe(false);
    expect(p.photoCredits).toHaveLength(5);
    expect(p.photoCredits?.every((c) => c.startsWith('https://commons.wikimedia.org/wiki/File:'))).toBe(true);
    expect(r.reports[0]?.tried).toContain('commons-gallery');
    // without the flag: no Commons request
    const m2 = mockFetch({ items: ITEMS });
    await wikiDetailsBatch(deps(m2.f), [ref('Hagia Sophia', HS)]);
    expect(m2.count('commons')).toBe(0);
  });

  it('streams per place in work order: wiki matches first, Nominatim ones later; final flags; progress counts', async () => {
    const cafeAt = near(HS, 700, 700);
    const m = mockFetch({
      items: ITEMS,
      reverse: [{ at: cafeAt, hit: { osm_type: 'node', osm_id: 1, lat: String(cafeAt.lat), lon: String(cafeAt.lng), category: 'amenity', type: 'cafe', name: 'Corner Test Cafe', extratags: {} } }],
    });
    const ups: DetailsUpdate[] = [];
    const prog: number[] = [];
    // the cafe is listed FIRST but resolves last
    await wikiDetailsBatch(deps(m.f), [ref('Corner Test Cafe', cafeAt), ref('Hagia Sophia', HS), ref('', HS)], { onPlace: (u) => ups.push(u), onProgress: (d) => prog.push(d) });
    const firstPerIndex = [...new Set(ups.map((u) => u.index))];
    expect(firstPerIndex[0]).toBe(2); // the unusable ref is final at once
    expect(firstPerIndex.indexOf(1)).toBeLessThan(firstPerIndex.indexOf(0));
    expect(ups.find((u) => u.index === 2)).toMatchObject({ place: null, final: true });
    const hs = ups.filter((u) => u.index === 1);
    expect(hs.at(-1)?.final).toBe(true);
    expect(hs.slice(0, -1).every((u) => !u.final)).toBe(true);
    expect(ups.filter((u) => u.final).map((u) => u.index).sort()).toEqual([0, 1, 2]);
    expect(prog).toEqual([1, 2, 3]);
  });

  it('cancellation: aborting after the first streamed place rejects with `aborted`; no Nominatim request follows', async () => {
    const m = mockFetch({ items: ITEMS });
    const ac = new AbortController();
    const refs = [ref('Hagia Sophia', HS), ref('Invented Shop', near(HS, 5000))];
    const p = wikiDetailsBatch(deps(m.f), refs, { signal: ac.signal, onPlace: () => ac.abort() });
    await expect(p).rejects.toMatchObject({ code: 'aborted' });
    expect(m.count('reverse')).toBe(0);
    const ac2 = new AbortController();
    ac2.abort();
    await expect(wikiDetailsBatch(deps(m.f), refs, { signal: ac2.signal })).rejects.toMatchObject({ code: 'aborted' });
  });

  it('caches per place for the session: the second call makes no requests and says so', async () => {
    const cache = new MemoryCache();
    const m = mockFetch({ items: ITEMS });
    const refs = [ref('Hagia Sophia Grand Mosque', near(HS, 15)), ref('Invented Shop', near(HS, 4000))];
    const a = await wikiDetailsBatch(deps(m.f, cache), refs);
    const n = m.log.length;
    expect(n).toBeGreaterThan(0);
    const ups: DetailsUpdate[] = [];
    const b = await wikiDetailsBatch(deps(m.f, cache), refs, { onPlace: (u) => ups.push(u) });
    expect(m.log.length).toBe(n);
    expect(b.reports.map((r) => r.tried)).toEqual([['cache'], ['cache']]);
    expect(b.places).toEqual(a.places);
    expect(ups.every((u) => u.final)).toBe(true);
    expect(b.reports[0]?.source).toBe('wikidata');
    // a different mode (gallery) is a different cache entry
    await wikiDetailsBatch(deps(m.f, cache), [refs[0] as PlaceRef], { photos: true });
    expect(m.log.length).toBeGreaterThan(n);
  });

  it('everything unreachable: rejects with a 502 (so callers can fall back), misses are not cached', async () => {
    const dead = (async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch;
    const cache = new MemoryCache();
    await expect(wikiDetailsBatch(deps(dead, cache), [ref('Hagia Sophia', HS)])).rejects.toMatchObject({ status: 502 });
    const m = mockFetch({ items: ITEMS });
    const r = await wikiDetailsBatch(deps(m.f, cache), [ref('Hagia Sophia', HS)]);
    expect(r.places[0]?.wikidata).toBe('Q12506');
  });
});

// ───────────── composite wiring ─────────────

describe('CompositePlacesProvider.detailsBatch', () => {
  const osmStub = (over: Partial<{ detailsBatch: (refs: readonly PlaceRef[], o?: { signal?: AbortSignal }) => Promise<(PlaceDetails | null)[]> }> = {}) => {
    const calls: PlaceRef[][] = [];
    return {
      calls,
      osm: {
        detailsBatch: async (refs: readonly PlaceRef[], o?: { signal?: AbortSignal }) => {
          calls.push([...refs]);
          return over.detailsBatch ? over.detailsBatch(refs, o) : refs.map(() => null);
        },
        photosFor: async () => ({ photos: [], photoCredits: [] }),
        photoUrl: (u: string) => u,
      },
    };
  };
  const mkc = (m: ReturnType<typeof mockFetch>, osm: ReturnType<typeof osmStub>['osm']) =>
    new CompositePlacesProvider({ fetch: m.f, cache: new MemoryCache(), osm: osm as never, overpass: { nearby: async () => [] } as never });

  it('keyless first: with Overpass never answering it is not even tried and the result is complete', async () => {
    const s = osmStub();
    const m = mockFetch({ items: ITEMS });
    const c = mkc(m, s.osm);
    const out = await c.detailsBatch([ref('Hagia Sophia Grand Mosque', near(HS, 10))]);
    expect(out[0]?.wikidata).toBe('Q12506');
    expect(s.calls).toHaveLength(0);
    const rep = await c.detailsBatchReport([ref('Topkapi Palace Museum', near(TK, 10))]);
    expect(rep.overpass).toBe('skipped');
    expect(rep.reports[0]?.source).toBe('wikidata');
    expect(rep.requests.sparql).toBe(1);
    const single = await c.details(ref('Hagia Sophia', HS));
    expect(single?.photos.length).toBeGreaterThan(0);
  });

  it('Overpass `always` that fails or hangs never fails or delays the result (budget) and does not change the places', async () => {
    const hang = osmStub({ detailsBatch: (_r, o) => new Promise((_res, rej) => o?.signal?.addEventListener('abort', () => rej(new Error('aborted')))) });
    const c = mkc(mockFetch({ items: ITEMS }), hang.osm);
    const t0 = Date.now();
    const rep = await c.detailsBatchReport([ref('Hagia Sophia', HS)], { overpass: 'always', overpassBudgetMs: 60 });
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(rep.overpass).toBe('failed');
    expect(rep.places[0]?.wikidata).toBe('Q12506');
    expect(rep.reports[0]?.tried).not.toContain('overpass');
    const down = osmStub({ detailsBatch: async () => { throw new Error('502'); } });
    expect((await mkc(mockFetch({ items: ITEMS }), down.osm).detailsBatchReport([ref('Hagia Sophia', HS)], { overpass: 'always' })).overpass).toBe('failed');
  });

  it('when a mirror answered recently, one short Overpass try adds the opening hours Wikidata cannot have', async () => {
    const hours = [[], [{ open: 540, close: 1020 }], [], [], [], [], []] as PlaceDetails['hours'];
    const s = osmStub({
      detailsBatch: async (refs) => refs.map((r) => ({ placeId: 'osm:way/1', name: r.name ?? '', address: '', coords: HS, category: 'culture', providerTypes: [], rating: null, ratingCount: null, priceLevel: null, hours, visitMinutes: 60, photos: [], indoor: true, mapsUrl: '', resolved: true, source: 'osm', matchConfidence: 0.9, phone: '+90 1' }) as PlaceDetails),
    });
    const m = mockFetch({ items: ITEMS });
    const overpass = { nearby: async () => [] };
    const c = new CompositePlacesProvider({ fetch: m.f, cache: new MemoryCache(), osm: s.osm as never, overpass: overpass as never, runners: { wikipedia: async () => undefined, wikidata: async () => undefined, nominatim: async () => undefined } });
    await c.nearbyStream({ lat: HS.lat, lng: HS.lng, radiusM: 1000 }); // a healthy Overpass answer: now "answered recently"
    expect(c.overpassRecentlyAnswered).toBe(true);
    const ups: DetailsUpdate[] = [];
    const rep = await c.detailsBatchReport([ref('Hagia Sophia Grand Mosque', near(HS, 10))], { onPlace: (u) => ups.push(u) });
    expect(rep.overpass).toBe('ok');
    expect(rep.places[0]).toMatchObject({ wikidata: 'Q12506', source: 'wikidata', phone: '+90 1' });
    expect(rep.places[0]?.hours).toBe(hours);
    expect(rep.reports[0]?.tried).toEqual(['wikidata-sparql', 'wikidata-entities', 'overpass']);
    expect(ups.at(-1)?.place?.hours).toBe(hours);
    expect(s.calls).toHaveLength(1);
  });

  it('name-only refs go through the Nominatim name search of the OSM provider (no Overpass); cancellation passes through', async () => {
    const found = { placeId: 'osm:node/1', name: 'Only A Name', address: '', coords: HS, category: 'food', providerTypes: [], rating: null, ratingCount: null, priceLevel: null, hours: null, visitMinutes: 60, photos: [], indoor: true, mapsUrl: '', resolved: true, source: 'osm', matchConfidence: 0.8 } as PlaceDetails;
    const s = osmStub({ detailsBatch: async (refs) => refs.map(() => found) });
    const c = mkc(mockFetch({ items: [] }), s.osm);
    const rep = await c.detailsBatchReport([{ name: 'Only A Name' }, ref('Hagia Sophia', HS)]);
    expect(rep.places[0]).toBe(found);
    expect(rep.reports[0]?.tried).toEqual(['nominatim-search']);
    expect(s.calls).toHaveLength(1);
    expect(s.calls[0]).toEqual([{ name: 'Only A Name' }]);
    const ac = new AbortController();
    ac.abort();
    await expect(c.detailsBatch([ref('Hagia Sophia', HS)], { signal: ac.signal })).rejects.toMatchObject({ code: 'aborted' });
  });

  it('when every keyless request fails the OSM provider is the fallback', async () => {
    const dead = (async () => { throw new Error('offline'); }) as unknown as typeof fetch;
    const fallback = { placeId: 'osm:node/1', name: 'X', address: '', coords: HS, category: 'food', providerTypes: [], rating: null, ratingCount: null, priceLevel: null, hours: null, visitMinutes: 60, photos: [], indoor: true, mapsUrl: '', resolved: true, source: 'osm', matchConfidence: 0.8 } as PlaceDetails;
    const s = osmStub({ detailsBatch: async (refs) => refs.map(() => fallback) });
    const c = new CompositePlacesProvider({ fetch: dead, cache: new MemoryCache(), osm: s.osm as never, overpass: { nearby: async () => [] } as never });
    expect(await c.detailsBatch([ref('X', HS)])).toEqual([fallback]);
  });
});
