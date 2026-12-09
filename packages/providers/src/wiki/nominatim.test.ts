import { beforeEach, describe, expect, it } from 'vitest';
import { setGeocodeSpacing } from '../geocode';
import { MemoryCache } from '../core';
import { DEFAULT_NOMINATIM_REQUESTS, KEYWORDS, nominatimNearby, tilesFor, viewbox, type NominatimHit } from './nominatimNearby';

beforeEach(() => setGeocodeSpacing(0));

const C = { lat: 41.01, lng: 28.98 };
let id = 0;
const hit = (name: string, type = 'restaurant', cls = 'amenity'): NominatimHit => ({
  place_id: ++id,
  osm_type: 'node',
  osm_id: id,
  lat: String(C.lat + 0.001),
  lon: String(C.lng + 0.001),
  category: cls,
  type,
  importance: 0.0001,
  name,
  extratags: null,
});
const page = (n: number, q: string): NominatimHit[] => Array.from({ length: n }, (_, i) => hit(`${q} ${++id}-${i}`, q === 'cafe' ? 'cafe' : 'restaurant'));

interface Req {
  q: string;
  box: string;
  exclude: number[];
}
function server(handler: (r: Req, n: number) => NominatimHit[] | number) {
  const reqs: Req[] = [];
  const f = (async (url: string) => {
    const u = new URL(url);
    const r: Req = { q: u.searchParams.get('q') ?? '', box: u.searchParams.get('viewbox') ?? '', exclude: (u.searchParams.get('exclude_place_ids') ?? '').split(',').filter(Boolean).map(Number) };
    reqs.push(r);
    const out = handler(r, reqs.length);
    return typeof out === 'number' ? new Response('x', { status: out }) : new Response(JSON.stringify(out), { status: 200 });
  }) as unknown as typeof fetch;
  return { f, reqs };
}
const run = (f: typeof fetch, o: Partial<Parameters<typeof nominatimNearby>[1]> = {}) => nominatimNearby({ fetch: f, cache: new MemoryCache() }, { lat: C.lat, lng: C.lng, radiusM: 1500, ...o });

describe('Nominatim paging', () => {
  it('a full page (40) asks for the next one with exclude_place_ids = everything seen; a short page ends the keyword', async () => {
    const seenIds: number[][] = [];
    const s = server((r) => {
      seenIds.push(r.exclude);
      const n = r.exclude.length === 0 ? 40 : r.exclude.length === 40 ? 40 : 7;
      return page(n, 'restaurant');
    });
    const r = await run(s.f, { categories: ['food'], keywords: [KEYWORDS[0]!] });
    expect(s.reqs).toHaveLength(3);
    expect(seenIds[0]).toEqual([]);
    expect(seenIds[1]).toHaveLength(40);
    expect(seenIds[2]).toHaveLength(80);
    expect(new Set(seenIds[2]).size).toBe(80);
    expect(r.items).toHaveLength(87);
    expect(r.requests).toBe(3);
  });

  it('pages are capped (maxPages) and deeper pages come after the first page of the next keyword', async () => {
    const s = server((_r) => page(40, 'restaurant'));
    await run(s.f, { keywords: [KEYWORDS[0]!, KEYWORDS[1]!], maxPages: 2 });
    // restaurant p1, cafe p1 (cheaper than restaurant p2), restaurant p2, cafe p2
    expect(s.reqs.map((r) => [r.q, r.exclude.length])).toEqual([['restaurant', 0], ['cafe', 0], ['restaurant', 40], ['cafe', 40]]);
  });

  it('the caller\'s category order drives keyword priority', async () => {
    const s = server(() => []);
    await run(s.f, { categories: ['shopping', 'food'] });
    expect(s.reqs[0]?.q).toBe('supermarket');
    expect(s.reqs.map((r) => r.q)).toContain('restaurant');
    expect(s.reqs.map((r) => r.q)).not.toContain('museum');
  });
});

describe('Nominatim tiling', () => {
  it('radius <= 2 km: one box; 2x2 up to 6 km; 3x3 beyond; centre tiles first; boxes stay inside the circle\'s square', () => {
    expect(tilesFor(C, 1.5)).toHaveLength(1);
    expect(tilesFor(C, 2)).toHaveLength(1);
    const four = tilesFor(C, 5);
    expect(four).toHaveLength(4);
    expect(four[0]?.halfKm).toBe(2.5);
    const nine = tilesFor(C, 9);
    expect(nine).toHaveLength(9);
    expect(nine[0]?.centre).toEqual(C); // the middle tile first
    expect(nine[0]?.halfKm).toBe(3);
    // the union of the tile boxes spans the whole square of the search circle
    const lats = nine.flatMap((t) => [t.centre.lat - t.halfKm / 111.32, t.centre.lat + t.halfKm / 111.32]);
    expect(Math.min(...lats)).toBeCloseTo(C.lat - 9 / 111.32, 4);
    expect(Math.max(...lats)).toBeCloseTo(C.lat + 9 / 111.32, 4);
  });

  it('everyday keywords are searched per tile (distinct viewboxes), other keywords in one big box', async () => {
    const s = server(() => []);
    await run(s.f, { radiusM: 5000, maxRequests: 40, categories: ['food', 'culture'] });
    const rest = s.reqs.filter((r) => r.q === 'restaurant');
    expect(rest).toHaveLength(4);
    expect(new Set(rest.map((r) => r.box)).size).toBe(4);
    const museum = s.reqs.filter((r) => r.q === 'museum');
    expect(museum.map((r) => r.box)).toEqual([viewbox(C, 5)]);
  });

  it('a dense centre does not hide the outskirts: tiles that are full page on, empty ones do not', async () => {
    const centreBox = new Set<string>();
    const s = server((r) => {
      if (!centreBox.size) centreBox.add(r.box);
      return r.box === [...centreBox][0] ? page(40, 'restaurant') : page(3, 'restaurant');
    });
    const r = await run(s.f, { radiusM: 5000, categories: ['food'], keywords: [KEYWORDS[0]!], maxRequests: 30 });
    // 4 tiles + 2 extra pages of the dense one
    expect(s.reqs).toHaveLength(6);
    expect(r.items.length).toBe(40 * 3 + 9);
  });
});

describe('Nominatim budget and manners', () => {
  it('never more network requests than the budget (default 20); cache hits are free', async () => {
    const s = server(() => page(40, 'restaurant'));
    const cache = new MemoryCache();
    const r = await nominatimNearby({ fetch: s.f, cache }, { lat: C.lat, lng: C.lng, radiusM: 8000 });
    expect(s.reqs).toHaveLength(DEFAULT_NOMINATIM_REQUESTS);
    expect(r.requests).toBe(20);
    const r2 = await nominatimNearby({ fetch: s.f, cache }, { lat: C.lat, lng: C.lng, radiusM: 8000, maxRequests: 5 });
    // cached requests are free, so the second query got further than 5 areas before spending its 5 new requests
    expect(r2.requests).toBe(5);
    expect(r2.asked).toBeGreaterThan(20);
    const s3 = server(() => []);
    await run(s3.f, { maxRequests: 3 });
    expect(s3.reqs).toHaveLength(3);
  });

  it('most valuable requests first and batches arrive incrementally', async () => {
    const s = server((r) => page(5, r.q));
    const batches: [string, number][] = [];
    await run(s.f, { maxRequests: 4, categories: ['food', 'cafe'], onBatch: (items, k) => batches.push([k, items.length]) });
    expect(batches.map(([k]) => k)).toEqual(['restaurant', 'cafe', 'bar', 'bakery']);
    expect(batches.every(([, n]) => n === 5)).toBe(true);
  });

  it('HTTP 429 stops the query politely (no further requests); three failures in a row stop it too', async () => {
    const s = server((_r, n) => (n === 2 ? 429 : page(3, 'restaurant')));
    const r = await run(s.f);
    expect(s.reqs).toHaveLength(2);
    expect(r.rateLimited).toBe(true);
    expect(r.items.length).toBeGreaterThan(0);
    const s2 = server(() => 500);
    await expect(run(s2.f)).rejects.toThrow(/Nominatim/);
    expect(s2.reqs).toHaveLength(3);
  });

  it('deadlineMs ends the query between requests without an error (the caller\'s wall clock minus a margin)', async () => {
    const s = server(() => page(40, 'restaurant'));
    const slow = (async (u: string, i?: RequestInit) => {
      await new Promise((r) => setTimeout(r, 30));
      return s.f(u, i);
    }) as unknown as typeof fetch;
    const r = await run(slow, { deadlineMs: 70, maxRequests: 20 });
    expect(r.deadlineHit).toBe(true);
    expect(r.requests).toBeGreaterThanOrEqual(2);
    expect(r.requests).toBeLessThan(6);
    expect(r.items.length).toBeGreaterThan(0);
  });

  it('cancellation: aborting between requests rejects with `aborted` and sends nothing more', async () => {
    const ac = new AbortController();
    const s = server(() => page(5, 'restaurant'));
    await expect(run(s.f, { signal: ac.signal, onBatch: (_i, k) => k === 'cafe' && ac.abort() })).rejects.toMatchObject({ code: 'aborted' });
    expect(s.reqs).toHaveLength(2);
  });
});
