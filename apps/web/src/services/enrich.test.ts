import type { Place, PlaceDetails, PlaceRef } from '@detour/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { reduceEnrichment, type EnrichBatch } from '../lib/enrichMerge';
import { Enricher, progressOf, type EnrichSnapshot } from './enrich';
import { statusLine } from '../components/EnrichStatus';

const place = (id: string, lat: number, over: Partial<Place> = {}): Place => ({
  id,
  name: `Test ${id}`,
  coords: { lat, lng: 20 },
  coordsSource: 'export',
  mapsUrl: 'https://www.google.com/maps?cid=1',
  category: 'other',
  categorySource: 'guess',
  mustSee: false,
  source: 'import',
  countryCode: 'AA',
  city: 'Alpha',
  ...over,
});
const det = (over: Partial<PlaceDetails> = {}): PlaceDetails => ({
  placeId: 'osm:node/1', name: 'x', address: '', coords: { lat: 1, lng: 2 }, category: 'food', providerTypes: [],
  rating: null, ratingCount: null, priceLevel: null, hours: [[{ open: 540, close: 1080 }], [], [], [], [], [], []],
  visitMinutes: 50, photos: [], indoor: true, mapsUrl: '', resolved: true, matchConfidence: 0.9, ...over,
});

function mkHost(init: Partial<EnrichSnapshot> = {}) {
  let st: EnrichSnapshot = { places: [], unresolved: [], enrich: {}, countries: { AA: true }, cities: { 'AA|Alpha': true }, stays: [], ...init };
  const applied: EnrichBatch[] = [];
  return {
    get: () => st,
    apply: (b: EnrichBatch) => {
      applied.push(b);
      const o = reduceEnrichment(st, b);
      st = { ...st, places: o.places, unresolved: o.unresolved, enrich: o.enrich, cities: o.cities, countries: o.countries };
    },
    applied,
    set: (p: Partial<EnrichSnapshot>) => (st = { ...st, ...p }),
  };
}

const until = async (f: () => boolean, ms = 3000): Promise<void> => {
  const t = Date.now();
  while (!f()) {
    if (Date.now() - t > ms) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 5));
  }
};
const FAST = { backoffBaseMs: 5, backoffMaxMs: 20, hiddenStopMs: 20 };

class FakeProvider {
  calls: PlaceRef[][] = [];
  running = 0;
  peak = 0;
  failTimes = 0;
  confidence = 0.9;
  delay = 0;
  byName: Record<string, PlaceDetails | null> = {};
  detailsBatch = async (refs: readonly PlaceRef[], o: { signal?: AbortSignal } = {}): Promise<(PlaceDetails | null)[]> => {
    this.calls.push([...refs]);
    this.running++;
    this.peak = Math.max(this.peak, this.running);
    try {
      if (this.delay) await new Promise((r) => setTimeout(r, this.delay));
      if (o.signal?.aborted) throw new Error('aborted');
      if (this.failTimes > 0) {
        this.failTimes--;
        throw new Error('down');
      }
      return refs.map((r) => (r.name && r.name in this.byName ? this.byName[r.name]! : det({ matchConfidence: this.confidence, coords: { lat: r.lat ?? 1, lng: r.lng ?? 2 } })));
    } finally {
      this.running--;
    }
  };
}
const geo = {
  calls: [] as string[][],
  reverseBatch: async (pts: Array<{ id: string }>) => {
    geo.calls.push(pts.map((p) => p.id));
    return { results: Object.fromEntries(pts.map((p) => [p.id, { city: 'Newtown', countryCode: 'AA' }])), pending: [] };
  },
};

let e: Enricher | null = null;
afterEach(() => {
  e?.stop();
  e = null;
  geo.calls = [];
});

describe('queue priorities', () => {
  it('works through the selected scope nearest to the first stay first, in batches of 30, one at a time', async () => {
    const places = Array.from({ length: 45 }, (_, i) => place(`p${i}`, 10 + i * 0.001));
    places.push(place('far', 11, { countryCode: 'BB', city: 'Beta' })); // outside the selection
    const host = mkHost({ places, stays: [{ coords: { lat: 10.044, lng: 20 } }] });
    const prov = new FakeProvider();
    prov.delay = 5;
    e = new Enricher(host, prov, geo, FAST);
    e.start();
    await until(() => Object.values(host.get().enrich).filter((x) => x.details === 'done').length === 45);
    expect(prov.calls.every((c) => c.length <= 30)).toBe(true);
    expect(prov.calls.length).toBeGreaterThanOrEqual(2);
    expect(prov.calls.flat()).toHaveLength(45);
    expect(prov.calls[0]![0]!.name).toBe('Test p44'); // nearest to the stay
    expect(prov.peak).toBe(1);
    expect(e.peak.details).toBe(1);
    expect(host.get().enrich.far?.details).toBeUndefined(); // not selected: no Overpass work
    expect(host.get().places.find((p) => p.id === 'p0')?.category).toBe('food');
  });

  it('with no selection nothing is looked up in detail; a selection change re-prioritises', async () => {
    const host = mkHost({ places: [place('a', 10), place('b', 11, { countryCode: 'BB', city: 'Beta' })], countries: {}, cities: {} });
    const prov = new FakeProvider();
    e = new Enricher(host, prov, geo, FAST);
    e.start();
    await new Promise((r) => setTimeout(r, 40));
    expect(prov.calls).toHaveLength(0);
    host.set({ countries: { BB: true }, cities: { 'BB|Beta': true } });
    e.poke();
    await until(() => host.get().enrich.b?.details === 'done');
    expect(host.get().enrich.a?.details).toBeUndefined();
    expect(prov.calls.flat().map((r) => r.name)).toEqual(['Test b']);
  });

  it('name-only places are looked up only when the user asks; city names only inside the selection (and for places found)', async () => {
    const u = place('ftid:1', 0, { coords: null, coordsSource: 'none', countryCode: undefined, city: undefined, name: 'Invented Cafe' });
    const host = mkHost({
      places: [place('a', 10), place('o', 12, { countryCode: 'BB', city: 'Area 1' })],
      unresolved: [u],
    });
    const prov = new FakeProvider();
    prov.byName['Invented Cafe'] = det({ coords: { lat: 10.001, lng: 20.001 }, countryCode: 'AA', matchConfidence: 0.8 });
    e = new Enricher(host, prov, geo, FAST);
    e.start();
    await until(() => host.get().enrich.a?.details === 'done');
    await new Promise((r) => setTimeout(r, 60));
    // nothing asked for: the name-only place was not sent anywhere
    expect(prov.calls.flat().map((r) => r.name)).not.toContain('Invented Cafe');
    expect(host.get().unresolved).toHaveLength(1);
    e.requestResolve(['ftid:1']);
    await until(() => host.get().places.some((p) => p.id === 'ftid:1') && host.get().enrich['ftid:1']?.city === 'done');
    const found = host.get().places.find((p) => p.id === 'ftid:1')!;
    expect(found.coordsSource).toBe('lookup');
    expect(host.get().unresolved).toHaveLength(0);
    // 'o' is outside the selected country: never reverse-geocoded, never sent to Overpass
    expect(geo.calls.flat()).not.toContain('o');
    expect(prov.calls.flat().map((r) => r.name)).not.toContain('Test o');
    expect(host.get().enrich.o).toBeUndefined();
    expect(progressOf(host.get())).toMatchObject({ nameFound: 1, nameTotal: 1 });
  });

  it('switched off: no request of any kind; switched on again it carries on', async () => {
    const host = mkHost({ places: [place('a', 10)], unresolved: [place('n', 0, { coords: null, coordsSource: 'none', name: 'Invented Bar' })] });
    const prov = new FakeProvider();
    e = new Enricher(host, prov, geo, FAST);
    e.setEnabled(false);
    e.setResolveEnabled(false);
    e.start();
    e.requestResolve();
    await new Promise((r) => setTimeout(r, 60));
    expect(prov.calls).toHaveLength(0);
    expect(geo.calls).toHaveLength(0);
    expect(e.getStatus().disabled).toBe(true);
    e.setEnabled(true);
    await until(() => host.get().enrich.a?.details === 'done');
    expect(prov.calls.flat().map((r) => r.name)).toContain('Invented Bar'); // asked for while off: sent only now
  });
});

describe('by-name resolution is its own, narrower permission', () => {
  it('lookups not accepted but name search allowed: only the asked names are searched; no details, no city, no photos', async () => {
    const host = mkHost({ places: [place('a', 10)], unresolved: [place('n', 0, { coords: null, coordsSource: 'none', name: 'Invented Bar' })] });
    const prov = new FakeProvider();
    const opts: Array<{ photos?: boolean }> = [];
    const orig = prov.detailsBatch;
    prov.detailsBatch = (refs, o) => (opts.push(o as { photos?: boolean }), orig(refs, o));
    e = new Enricher(host, prov, geo, FAST);
    e.setEnabled(false);
    e.setResolveEnabled(true);
    e.start();
    await new Promise((r) => setTimeout(r, 60));
    expect(prov.calls).toHaveLength(0); // nothing before the click
    e.requestResolve();
    await until(() => prov.calls.length > 0);
    await new Promise((r) => setTimeout(r, 60));
    expect(prov.calls.flat().map((r) => r.name)).toEqual(['Invented Bar']);
    expect(opts.every((o) => !o.photos)).toBe(true);
    expect(host.get().enrich.a).toBeUndefined();
    expect(geo.calls).toHaveLength(0);
  });
});

describe('results', () => {
  it('low confidence leaves the guess and marks none; manual category is never overwritten', async () => {
    const host = mkHost({
      places: [place('a', 10), place('m', 10.001, { category: 'viewpoint', categorySource: 'manual' })],
    });
    const prov = new FakeProvider();
    e = new Enricher(host, prov, geo, FAST);
    e.start();
    await until(() => host.get().enrich.m?.details === 'done');
    expect(host.get().places.find((p) => p.id === 'm')).toMatchObject({ category: 'viewpoint', categorySource: 'manual', visitMinutes: 50 });
    e.stop();
    prov.confidence = 0.3;
    host.set({ places: [...host.get().places, place('low', 10.002)] });
    e.start();
    await until(() => host.get().enrich.low?.details === 'none');
    expect(host.get().places.find((p) => p.id === 'low')).toMatchObject({ category: 'other', categorySource: 'guess' });
  });

  it('finished places are not looked up again after a reload (persisted status)', async () => {
    const host = mkHost({ places: [place('a', 10), place('b', 10.001)] });
    const prov = new FakeProvider();
    e = new Enricher(host, prov, geo, FAST);
    e.start();
    await until(() => host.get().enrich.b?.details === 'done' && host.get().enrich.a?.details === 'done');
    e.stop();
    const saved = JSON.parse(JSON.stringify(host.get().enrich));
    saved.b = { details: 'pending' }; // interrupted by the reload
    const prov2 = new FakeProvider();
    const host2 = mkHost({ places: host.get().places, enrich: saved });
    const e2 = new Enricher(host2, prov2, geo, FAST);
    e2.start();
    await until(() => host2.get().enrich.b?.details === 'done');
    e2.stop();
    expect(prov2.calls.flat().map((r) => r.name)).toEqual(['Test b']);
  });
});

describe('pause, back-off, hidden tab', () => {
  it('pause stops work, resume continues', async () => {
    const places = Array.from({ length: 50 }, (_, i) => place(`p${i}`, 10 + i * 0.001));
    const host = mkHost({ places });
    const prov = new FakeProvider();
    prov.delay = 15;
    e = new Enricher(host, prov, geo, FAST);
    e.start();
    await until(() => prov.calls.length >= 1);
    e.pause();
    expect(e.getStatus().paused).toBe(true);
    await new Promise((r) => setTimeout(r, 60));
    const n = prov.calls.length;
    await new Promise((r) => setTimeout(r, 60));
    expect(prov.calls.length).toBe(n);
    expect(Object.values(host.get().enrich).some((x) => x.details === 'pending')).toBe(false);
    e.resume();
    await until(() => Object.values(host.get().enrich).filter((x) => x.details === 'done').length === 50);
  });

  it('backs off exponentially, recovers by itself', async () => {
    const host = mkHost({ places: [place('a', 10)] });
    const prov = new FakeProvider();
    prov.failTimes = 2;
    e = new Enricher(host, prov, geo, FAST);
    e.start();
    await until(() => e!.getStatus().failing);
    await until(() => host.get().enrich.a?.details === 'done');
    expect(prov.calls).toHaveLength(3);
    expect(e.getStatus().failing).toBe(false);
  });

  it('stops after the retry cap until "retry now"', async () => {
    const host = mkHost({ places: [place('a', 10)] });
    const prov = new FakeProvider();
    prov.failTimes = 1000;
    e = new Enricher(host, prov, geo, { ...FAST, maxRetries: 3 });
    e.start();
    await until(() => e!.getStatus().tracks.details === 'stopped');
    expect(prov.calls).toHaveLength(3);
    const line = statusLine(progressOf(host.get()), e.getStatus());
    expect(line?.text).toMatch(/^Photos and types for 0 of 1 places · opening hours for 0\. The public data services did not answer/);
    prov.failTimes = 0;
    e.retryNow();
    await until(() => host.get().enrich.a?.details === 'done');
    expect(e.getStatus().failing).toBe(false);
  });

  it('aborts after the tab is hidden for a while and continues when visible again', async () => {
    const places = Array.from({ length: 50 }, (_, i) => place(`p${i}`, 10 + i * 0.001));
    const host = mkHost({ places });
    const prov = new FakeProvider();
    prov.delay = 10;
    e = new Enricher(host, prov, geo, FAST);
    e.start();
    await until(() => prov.calls.length >= 1);
    e.setHidden(true);
    await until(() => e!.getStatus().hidden);
    await new Promise((r) => setTimeout(r, 40));
    const n = prov.calls.length;
    await new Promise((r) => setTimeout(r, 40));
    expect(prov.calls.length).toBe(n);
    e.setHidden(false);
    await until(() => Object.values(host.get().enrich).filter((x) => x.details === 'done').length === 50);
  });

  it('a short hide does not stop anything', async () => {
    const host = mkHost({ places: [place('a', 10)] });
    const prov = new FakeProvider();
    e = new Enricher(host, prov, geo, { ...FAST, hiddenStopMs: 1000 });
    e.setHidden(true);
    e.setHidden(false);
    expect(e.getStatus().hidden).toBe(false);
  });
});

describe('streamed details', () => {
  it('applies each answer as it arrives (batched), provisional data keeps the place pending until the final one', async () => {
    const host = mkHost({ places: [place('a', 10), place('b', 10.001)] });
    const seen: Array<Record<string, string | undefined>> = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const prov = {
      detailsBatch: async (refs: readonly PlaceRef[], o: { onPlace?: (u: { index: number; place: PlaceDetails | null; final: boolean }) => void }) => {
        o.onPlace?.({ index: 0, place: det({ category: 'viewpoint', photos: ['https://commons.wikimedia.org/wiki/Special:FilePath/A.jpg?width=640'], photoCredits: ['https://commons.wikimedia.org/wiki/File:A.jpg'] }), final: false });
        await gate;
        return refs.map(() => det({ category: 'viewpoint' }));
      },
    };
    e = new Enricher(host, prov, geo, { ...FAST, flushMs: 5 });
    e.start();
    await until(() => host.get().places.find((p) => p.id === 'a')?.photos?.length === 1);
    seen.push({ a: host.get().enrich.a?.details, b: host.get().enrich.b?.details });
    expect(seen[0]).toEqual({ a: 'pending', b: 'pending' }); // data is in, the status is not final yet
    expect(host.get().places.find((p) => p.id === 'a')).toMatchObject({ category: 'viewpoint', photoCredits: ['https://commons.wikimedia.org/wiki/File:A.jpg'] });
    release();
    await until(() => host.get().enrich.b?.details === 'done' && host.get().enrich.a?.details === 'done');
  });

  it('a provider with nothing usable for a place (null) ends as none, not as a retry', async () => {
    const host = mkHost({ places: [place('a', 10)] });
    const prov = new FakeProvider();
    prov.byName['Test a'] = null;
    e = new Enricher(host, prov, geo, FAST);
    e.start();
    await until(() => host.get().enrich.a?.details === 'none');
    expect(e.getStatus().failing).toBe(false);
  });

  it('never overwrites a manual category from a streamed answer', async () => {
    const host = mkHost({ places: [place('m', 10, { category: 'viewpoint', categorySource: 'manual' })] });
    const prov = {
      detailsBatch: async (refs: readonly PlaceRef[], o: { onPlace?: (u: { index: number; place: PlaceDetails | null; final: boolean }) => void }) => {
        o.onPlace?.({ index: 0, place: det({ category: 'food' }), final: true });
        return refs.map(() => det({ category: 'food' }));
      },
    };
    e = new Enricher(host, prov, geo, { ...FAST, flushMs: 1 });
    e.start();
    await until(() => host.get().enrich.m?.details === 'done');
    expect(host.get().places[0]).toMatchObject({ category: 'viewpoint', categorySource: 'manual' });
  });
});

describe('status line', () => {
  const rt = (tracks: Partial<Record<'details' | 'resolved' | 'city', 'idle' | 'working'>> = {}) => ({
    paused: false, failing: false, hidden: false, tracks: { details: 'idle' as const, resolved: 'idle' as const, city: 'idle' as const, ...tracks },
  });
  it('shows truthful counts while working and when finished', () => {
    const p = { scope: 40, scopeDone: 12, matched: 9, withHours: 4, nameFound: 0, nameTotal: 0, cityTodo: 0, cityDone: 0 };
    expect(statusLine(p, rt({ details: 'working' }))).toMatchObject({ text: 'Looking up place details…', done: 12, total: 40, working: true });
    const fin = statusLine({ ...p, scopeDone: 40, matched: 23, withHours: 14 }, rt());
    expect(fin?.text).toBe('Photos and types for 23 of 40 places · opening hours for 14');
    expect(statusLine({ ...p, scopeDone: 40, matched: 23, withHours: 6 }, rt())?.text).toBe('Photos and types for 23 of 40 places · opening hours for 6 (rarely in open data)');
    expect(statusLine({ ...p, scopeDone: 40, matched: 0, withHours: 0 }, rt())?.text).toMatch(/No confident match/);
    expect(statusLine({ ...p, scope: 0, scopeDone: 0 }, rt())).toBeNull();
  });
});
