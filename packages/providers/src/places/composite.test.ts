import { describe, expect, it } from 'vitest';
import { MemoryCache } from '../core';
import { balance, CompositePlacesProvider, expectedEveryday, mergePlaces, type SourceId, type SourceRunner } from './composite';
import type { PlaceDetails } from './types';

const C = { lat: 41.0, lng: 29.0 };
/** ~metres east of the centre */
const east = (m: number) => ({ lat: C.lat, lng: C.lng + m / (111_320 * Math.cos((C.lat * Math.PI) / 180)) });

let n = 0;
function pd(o: Partial<PlaceDetails> & { name: string }): PlaceDetails {
  return {
    placeId: `osm:node/${++n}`,
    address: '',
    coords: east(100),
    category: 'culture',
    providerTypes: [],
    rating: null,
    ratingCount: null,
    priceLevel: null,
    hours: null,
    visitMinutes: 60,
    photos: [],
    indoor: true,
    mapsUrl: 'https://www.google.com/maps/search/?api=1&query=0,0',
    resolved: true,
    source: 'osm',
    popularity: 10,
    ...o,
  };
}
const wp = (name: string, qid: string, o: Partial<PlaceDetails> = {}) => pd({ name, placeId: `wd:${qid}`, wikidata: qid, wikipedia: `en:${name}`, source: 'wikipedia', popularity: 30, ...o });
const wd = (name: string, qid: string, o: Partial<PlaceDetails> = {}) => pd({ name, placeId: `wd:${qid}`, wikidata: qid, source: 'wikidata', popularity: 60, ...o });
const hours = [[], [{ open: 540, close: 1020 }], [], [], [], [], []] as PlaceDetails['hours'];

describe('mergePlaces', () => {
  it('Wikidata replaces the provisional Wikipedia entry of the same QID, keeping what only Wikipedia has', () => {
    const out = mergePlaces([
      { source: 'wikipedia', items: [wp('Test Tower (old title)', 'Q1', { category: 'viewpoint', photos: ['https://commons.wikimedia.org/wiki/Special:FilePath/Thumb.jpg?width=800'], photoCredits: ['c-thumb'] })] },
      { source: 'wikidata', items: [wd('Test Tower', 'Q1', { category: 'culture', photos: ['https://commons.wikimedia.org/wiki/Special:FilePath/Main.jpg?width=800', 'https://commons.wikimedia.org/wiki/Special:FilePath/Thumb.jpg?width=800'], photoCredits: ['c-main', 'c-thumb'], website: 'https://t.example.test' })] },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ name: 'Test Tower', category: 'culture', source: 'wikidata', placeId: 'wd:Q1', wikipedia: 'en:Test Tower (old title)', website: 'https://t.example.test', popularity: 60 });
    expect(out[0]?.photos).toHaveLength(2); // union by file
    expect(out[0]?.photoCredits).toEqual(['c-main', 'c-thumb']);
  });

  it('Wikipedia pages whose QID Wikidata rejected as not-a-place are dropped', () => {
    const out = mergePlaces([
      { source: 'wikipedia', items: [wp('Test Song Contest', 'Q2'), wp('Test Mosque', 'Q3')] },
      { source: 'wikidata', items: [], rejected: ['Q2'] },
    ]);
    expect(out.map((p) => p.name)).toEqual(['Test Mosque']);
  });

  it('same OSM id, or same normalised name within 60 m, is one place; priority Wikidata > Overpass > Nominatim > Wikipedia; hours from whoever has them', () => {
    const overpass = pd({ name: 'Café Örnek', placeId: 'osm:node/5', category: 'cafe', source: 'osm', hours, address: 'Test Street 1', providerTypes: ['amenity=cafe'] });
    const nominatim = pd({ name: 'Cafe Ornek', placeId: 'osm:node/5', category: 'cafe', source: 'osm', website: 'https://cafe.example.test', popularity: 40 });
    const nearName = pd({ name: 'CAFE ORNEK', placeId: 'osm:way/9', category: 'cafe', coords: east(130), source: 'osm', phone: '+90 1' });
    const far = pd({ name: 'Cafe Ornek', placeId: 'osm:node/6', category: 'cafe', coords: east(900), source: 'osm' });
    const out = mergePlaces([
      { source: 'nominatim', items: [nominatim, nearName, far] },
      { source: 'overpass', items: [overpass] },
    ]);
    expect(out).toHaveLength(2); // the far one is a different branch
    const m = out.find((p) => p.placeId === 'osm:node/5')!;
    expect(m).toMatchObject({ name: 'Café Örnek', address: 'Test Street 1', website: 'https://cafe.example.test', phone: '+90 1', popularity: 40 });
    expect(m.hours).toBe(hours);
    expect(m.providerTypes).toEqual(['amenity=cafe']);
  });

  it('an OSM item with a Wikidata tag joins the Wikidata item of the same QID and takes its stable id', () => {
    const osm = pd({ name: 'Eski Hamam', placeId: 'osm:way/77', wikidata: 'Q9', hours, source: 'osm', coords: east(500) });
    const out = mergePlaces([
      { source: 'overpass', items: [osm] },
      { source: 'wikidata', items: [wd('Old Bath', 'Q9', { coords: east(520) })] },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ name: 'Old Bath', placeId: 'wd:Q9', hours });
  });

  it('different names at one spot stay separate; unnamed and coordinate-less entries are dropped', () => {
    const out = mergePlaces([
      { source: 'nominatim', items: [pd({ name: 'Alpha Museum' }), pd({ name: 'Beta Restaurant', category: 'food' }), pd({ name: ' ' }), pd({ name: 'Ghost', coords: null })] },
    ]);
    expect(out.map((p) => p.name).sort()).toEqual(['Alpha Museum', 'Beta Restaurant']);
  });
});

const BUDGET = { wikipedia: 60, wikidata: 60, nominatim: 60, overpass: 60 };
const mk = (runners: Partial<Record<SourceId, SourceRunner>>, budgetMs: Partial<Record<SourceId, number>> = BUDGET) =>
  new CompositePlacesProvider({ cache: new MemoryCache(), budgetMs, runners });
const q = { lat: C.lat, lng: C.lng, radiusM: 5000 };
const never: SourceRunner = () => new Promise(() => undefined);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('balance', () => {
  it('no category takes more than 45 % of the cap while others wait; fills up when others run out', () => {
    const many = [...Array.from({ length: 30 }, (_, i) => pd({ name: `Mosque ${i}`, popularity: 90 - i })), ...Array.from({ length: 10 }, (_, i) => pd({ name: `Cafe ${i}`, category: 'cafe', popularity: 5 }))];
    const out = balance(many, 20);
    expect(out).toHaveLength(20);
    expect(out.filter((p) => p.category === 'cafe')).toHaveLength(9);
    expect(out.filter((p) => p.category === 'culture')).toHaveLength(11);
    expect(balance(many.slice(0, 30), 20)).toHaveLength(20); // only one category: filled from the spill
    expect(balance(many, 100)).toHaveLength(40);
  });
});

describe('CompositePlacesProvider.nearbyStream', () => {
  it('shows each source as it arrives, then the merged result with every status terminal', async () => {
    const p = mk({
      wikipedia: async (_q, { emit }) => emit([wp('Test Tower', 'Q1')]),
      wikidata: async (_q, { emit }) => {
        await sleep(10);
        emit([wd('Test Tower', 'Q1'), wd('Test Mosque', 'Q2')]);
      },
      nominatim: async (_q, { emit }) => {
        await sleep(20);
        emit([pd({ name: 'Corner Cafe', category: 'cafe' })]);
      },
      overpass: async (_q, { emit }) => {
        await sleep(30);
        emit([]);
      },
    });
    const seen: Array<[SourceId, number, number]> = [];
    const r = await p.nearbyStream(q, { onBatch: (s, items, v) => seen.push([s, items.length, v.items.length]) });
    expect(seen).toEqual([['wikipedia', 1, 1], ['wikidata', 2, 2], ['nominatim', 1, 3], ['overpass', 0, 3]]);
    expect(r.items.map((x) => x.name).sort()).toEqual(['Corner Cafe', 'Test Mosque', 'Test Tower']);
    expect(r.statuses.wikipedia).toMatchObject({ state: 'ok', count: 1, partial: false });
    expect(r.statuses.overpass.state).toBe('empty');
    expect(Object.values(r.statuses).every((s) => s.state !== 'pending')).toBe(true);
    expect(r.statuses.wikipedia.firstMs).not.toBeNull();
  });

  it('a source that hangs forever times out: terminal state, the others are untouched', async () => {
    const p = mk({
      wikipedia: async (_q, { emit }) => emit([wp('Test Tower', 'Q1')]),
      wikidata: async () => undefined,
      nominatim: async () => undefined,
      overpass: never,
    });
    const t0 = Date.now();
    const r = await p.nearbyStream(q);
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(r.statuses.overpass).toMatchObject({ state: 'failed', error: 'timed out' });
    expect(r.statuses.wikidata.state).toBe('empty');
    expect(r.items).toHaveLength(1);
  });

  it('delivered something and then timed out = ok but partial; late emits are ignored', async () => {
    let late: (() => void) | undefined;
    const p = mk({
      wikipedia: async () => undefined,
      wikidata: async () => undefined,
      nominatim: async (_q, { emit }) => {
        emit([pd({ name: 'Early Cafe', category: 'cafe' })]);
        await new Promise<void>((r) => (late = () => (emit([pd({ name: 'Late Cafe', category: 'cafe' })]), r())));
      },
      overpass: async () => undefined,
    });
    const r = await p.nearbyStream(q);
    expect(r.statuses.nominatim).toMatchObject({ state: 'ok', partial: true, count: 1 });
    late?.();
    expect(r.items.map((x) => x.name)).toEqual(['Early Cafe']);
  });

  it('a failing source is reported, the rest still shows; all failing: nearby() rejects, stream does not', async () => {
    const boom: SourceRunner = async () => {
      throw new Error('HTTP 502');
    };
    const p = mk({ wikipedia: async (_q, { emit }) => emit([wp('Test Tower', 'Q1')]), wikidata: boom, nominatim: boom, overpass: boom });
    const r = await p.nearbyStream(q);
    expect(r.statuses.wikidata).toMatchObject({ state: 'failed', error: 'HTTP 502' });
    expect((await p.nearby(q)).map((x) => x.name)).toEqual(['Test Tower']);
    const dead = mk({ wikipedia: boom, wikidata: boom, nominatim: boom, overpass: boom });
    const rd = await dead.nearbyStream(q);
    expect(rd.items).toEqual([]);
    expect(Object.values(rd.statuses).every((s) => s.state === 'failed')).toBe(true);
    await expect(dead.nearby(q)).rejects.toThrow(/unavailable/);
  });

  it('cancellation: aborting the signal settles at once and tells the sources', async () => {
    let signalSeen: AbortSignal | undefined;
    const p = mk(
      { wikipedia: never, wikidata: async (_q, { signal }) => ((signalSeen = signal), never(_q, { signal, emit: () => undefined })), nominatim: never, overpass: never },
      { wikipedia: 5000, wikidata: 5000, nominatim: 5000, overpass: 5000 },
    );
    const ac = new AbortController();
    const t0 = Date.now();
    const pending = p.nearbyStream(q, { signal: ac.signal });
    setTimeout(() => ac.abort(), 20);
    const r = await pending;
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(signalSeen?.aborted).toBe(true);
    expect(Object.values(r.statuses).every((s) => s.state === 'failed' && s.error === 'cancelled')).toBe(true);
    // already aborted: returns immediately
    const ac2 = new AbortController();
    ac2.abort();
    const r2 = await p.nearbyStream(q, { signal: ac2.signal });
    expect(r2.statuses.wikipedia.state).toBe('failed');
  });

  it('category filter and radius apply to everything a source returns; limit caps the merge', async () => {
    const p = mk({
      wikipedia: async (_q, { emit }) => emit([wp('Test Tower', 'Q1', { category: 'viewpoint' }), wp('Far Away', 'Q2', { coords: east(9000) })]),
      wikidata: async (_q, { emit }) => emit([wd('Test Museum', 'Q3')]),
      nominatim: async () => undefined,
      overpass: async () => undefined,
    });
    const r = await p.nearbyStream({ ...q, categories: ['culture'] });
    expect(r.items.map((x) => x.name)).toEqual(['Test Museum']);
    expect((await p.nearbyStream({ ...q, limit: 1 })).items).toHaveLength(1);
  });

  it('default Overpass runner is a bonus: ONE request, a failure is no degraded state and is not retried for a while', async () => {
    const calls: Array<string[] | undefined> = [];
    let fail = true;
    const overpass = {
      async nearby(query: { categories?: string[] }) {
        calls.push(query.categories);
        if (fail) throw new Error('busy');
        return [pd({ name: 'OP', category: 'food' })];
      },
    };
    const p = new CompositePlacesProvider({
      cache: new MemoryCache(),
      overpass: overpass as never,
      runners: { wikipedia: async (_q, { emit }) => emit([wp('Test Tower', 'Q1')]), wikidata: async () => undefined, nominatim: async () => undefined },
    });
    const r = await p.nearbyStream({ ...q, categories: ['food', 'activity'] });
    expect(calls).toEqual([['food', 'activity']]);
    expect(r.statuses.overpass).toMatchObject({ state: 'failed', bonus: true });
    expect(r.degraded).toBe(false);
    // cooled down: no second request
    await p.nearbyStream(q);
    expect(calls).toHaveLength(1);
    expect(p.overpassRecentlyAnswered).toBe(false);
  });

  it('degraded reflects non-bonus sources only; a healthy Overpass marks itself as answered', async () => {
    const overpass = { nearby: async () => [pd({ name: 'OP', category: 'food' })] };
    const boom: SourceRunner = async () => {
      throw new Error('HTTP 502');
    };
    const p = new CompositePlacesProvider({ cache: new MemoryCache(), overpass: overpass as never, runners: { wikipedia: async () => undefined, wikidata: boom, nominatim: async () => undefined } });
    const r = await p.nearbyStream(q);
    expect(r.degraded).toBe(true);
    expect(r.statuses.overpass).toMatchObject({ state: 'ok', count: 1 });
    expect(p.overpassRecentlyAnswered).toBe(true);
  });

  it('everydayCoverage: thin until enough food + cafe places came back for the radius; irrelevant when not asked for', async () => {
    const eats = (n: number) => Array.from({ length: n }, (_, i) => pd({ name: `Eat ${i}`, category: i % 2 ? 'cafe' : 'food', coords: east(10 * i) }));
    const none: SourceRunner = async () => undefined;
    const mkc = (items: PlaceDetails[]) => mk({ wikipedia: none, wikidata: none, nominatim: async (_q, { emit }) => emit(items), overpass: none });
    expect(expectedEveryday(1000)).toBe(10);
    expect(expectedEveryday(5000)).toBe(26);
    expect(expectedEveryday(50_000)).toBe(30);
    expect((await mkc(eats(3)).nearbyStream({ ...q, radiusM: 1000 })).everydayCoverage).toBe('thin');
    expect((await mkc(eats(12)).nearbyStream({ ...q, radiusM: 1000 })).everydayCoverage).toBe('good');
    expect((await mkc(eats(12)).nearbyStream({ ...q, radiusM: 5000 })).everydayCoverage).toBe('thin');
    expect((await mkc([]).nearbyStream({ ...q, radiusM: 1000, categories: ['culture'] })).everydayCoverage).toBe('good');
  });

  it('capabilities stay "no ratings, no price"; details/photos delegate to the OSM provider', async () => {
    const p = mk({});
    expect(p.capabilities).toEqual({ ratings: false, price: false, popularTimes: false, photos: true });
    expect(p.photoUrl('https://commons.wikimedia.org/wiki/Special:FilePath/A.jpg?width=800', 120)).toContain('width=120');
    expect(p.mock).toBe(false);
  });
});
