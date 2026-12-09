import { MemoryCache } from '@detour/providers';
import type { Place } from '@detour/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTripEngine } from '../engine';
import { fakeRouting, grid } from '../engine/testkit';
import { setEngine } from './engine';
import { CORRUPT_KEY, hydrate, serializeState, STORAGE_KEY, writeState } from './persist';
import { useStore } from './store';
import { resetTripRuntime } from './tripSlice';

const stats = { total: 0, withCoords: 0, recoveredFromUrl: 0, unresolved: 0, duplicatesRemoved: 0, missingCountry: 0, skipped: 0 };
const S = () => useStore.getState();

class FakeStorage {
  m = new Map<string, string>();
  quota = Infinity;
  get length(): number {
    return this.m.size;
  }
  key(i: number): string | null {
    return [...this.m.keys()][i] ?? null;
  }
  getItem(k: string): string | null {
    return this.m.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    const used = [...this.m.entries()].filter(([x]) => x !== k).reduce((n, [, x]) => n + x.length, 0);
    if (used + v.length > this.quota) throw new DOMException('full', 'QuotaExceededError');
    this.m.set(k, v);
  }
  removeItem(k: string): void {
    this.m.delete(k);
  }
}

let ss: FakeStorage;
beforeEach(() => {
  setEngine(
    createTripEngine({ routing: fakeRouting(), weather: { days: async () => [] }, fx: { rates: async (b: string) => ({ base: b, rates: {} }) }, cache: new MemoryCache() }),
  );
  S().startOver();
  ss = new FakeStorage();
  vi.stubGlobal('sessionStorage', ss);
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined });
});
afterEach(() => {
  resetTripRuntime();
  setEngine(null);
  vi.unstubAllGlobals();
});

const trip = (n: number): Place[] => grid(n).map((p) => ({ ...p, countryCode: 'AA', city: 'Testville' }));
const open = (n = 8): void => {
  S().loadImport(trip(n), [], stats);
  S().toggleCountry('AA');
  S().setStep('setup');
};

describe('hydrate validation', () => {
  it('restores what it wrote (round trip), including hold and step', () => {
    open();
    S().addDiscovered({ ...trip(1)[0]!, id: 'osm:node/1', name: 'Added', coords: { lat: 40.02, lng: 10.02 } });
    ss.setItem(STORAGE_KEY, serializeState(S()));
    S().startOver();
    hydrate();
    expect(S().step).toBe('setup');
    expect(S().places).toHaveLength(9);
    expect(S().hold).toEqual(['osm:node/1']);
    expect(S().leftover).toContain('osm:node/1');
  });

  const corrupt: Array<[string, string]> = [
    ['truncated JSON', '{"app":"detour","version":1,"places":[{"id":"a"'],
    ['not an object', '[1,2,3]'],
    ['wrong types', JSON.stringify({ app: 'detour', version: 1, places: 'nope', stays: 5 })],
    ['an old version tag', JSON.stringify({ app: 'detour', version: 0, places: [] })],
    ['the old flat shape (no trip tag)', JSON.stringify({ places: [], countries: {}, step: 'plan' })],
    [
      'a hostile payload',
      JSON.stringify({
        app: 'detour', version: 1, __proto__: { polluted: 1 }, places: [{ id: '__proto__', name: '<img src=x onerror=1>', coords: { lat: 'NaN', lng: 1 } }],
        ui: { step: '__proto__', discover: { q: { toString: 1 } } },
      }),
    ],
  ];
  for (const [what, raw] of corrupt) {
    it(`starts clean on ${what}, keeps a small copy aside, and does not throw`, () => {
      ss.setItem(STORAGE_KEY, raw);
      expect(() => hydrate()).not.toThrow();
      expect(S().hydrated).toBe(true);
      expect(S().places).toEqual([]);
      expect(S().step).toBe('import');
      expect(ss.getItem(STORAGE_KEY)).toBeNull();
      expect(ss.getItem(CORRUPT_KEY)).toBe(raw);
      expect(({} as { polluted?: number }).polluted).toBeUndefined();
    });
  }

  it('does not keep a huge corrupt blob', () => {
    ss.setItem(STORAGE_KEY, '{' + 'x'.repeat(300_000));
    hydrate();
    expect(ss.getItem(CORRUPT_KEY)).toBeNull();
  });

  it('a damaged plan is rebuilt from places and settings instead of losing the trip', () => {
    open();
    const j = JSON.parse(serializeState(S())) as { assignments: Array<{ placeIds: string[] }> };
    j.assignments[0]!.placeIds.push('ghost');
    ss.setItem(STORAGE_KEY, JSON.stringify(j));
    S().startOver();
    hydrate();
    expect(S().places).toHaveLength(8);
    expect(S().plan).not.toBeNull();
    expect(S().assignments.flatMap((a) => a.placeIds)).not.toContain('ghost');
  });

  it('rebuilds outbound links: a hostile mapsUrl never survives a reload', () => {
    open();
    const j = JSON.parse(serializeState(S())) as { places: Array<{ mapsUrl: string; website: string }> };
    j.places[0]!.mapsUrl = 'javascript:alert(1)';
    j.places[0]!.website = 'javascript:alert(2)';
    ss.setItem(STORAGE_KEY, JSON.stringify(j));
    S().startOver();
    hydrate();
    expect(S().places[0]!.mapsUrl.startsWith('https://')).toBe(true);
    expect(S().places[0]!.website).toBeUndefined();
  });

  it('purges old-scheme cache entries on startup but keeps the saved trip and flags', () => {
    open();
    ss.setItem(STORAGE_KEY, serializeState(S()));
    ss.setItem('detour:enrich', 'off');
    ss.setItem('detour:osm:old', JSON.stringify({ v: 'x', e: 9e15, t: 1 }));
    S().startOver();
    hydrate();
    expect(ss.getItem('detour:osm:old')).toBeNull();
    expect(ss.getItem(STORAGE_KEY)).not.toBeNull();
    expect(ss.getItem('detour:enrich')).toBe('off');
    expect(S().places).toHaveLength(8);
  });
});

describe('writeState under a full storage', () => {
  const big = (n: number): Place[] => Array.from({ length: n }, (_, i) => ({ ...trip(1)[0]!, id: `big${i}`, name: `Invented place ${i}`, address: 'x'.repeat(80), coords: { lat: 40 + (i % 50) * 0.001, lng: 10 + Math.floor(i / 50) * 0.001 }, countryCode: 'AA', city: 'Testville' }));

  it('500 places with filled caches: caches are evicted, the trip is kept', () => {
    S().loadImport(big(500), [], stats);
    S().toggleCountry('AA');
    const need = serializeState(S()).length;
    // caches fill whatever the trip leaves free
    for (let i = 0; i < 40; i++) ss.setItem(`detour:c:engine:k${i}`, JSON.stringify({ v: 'y'.repeat(20_000), e: 9e15, t: i }));
    ss.quota = need + 50_000;
    expect(writeState(S(), ss as unknown as Storage)).toBe(true);
    const strip = (x: string): unknown => ({ ...(JSON.parse(x) as object), exportedAt: 0 });
    expect(strip(ss.getItem(STORAGE_KEY)!)).toEqual(strip(serializeState(S())));
    expect([...ss.m.keys()].filter((k) => k.startsWith('detour:c:'))).toEqual([]);
  });

  it('when it cannot fit at all it never writes a partial state and drops the stale one', () => {
    S().loadImport(big(500), [], stats);
    S().toggleCountry('AA');
    ss.setItem(STORAGE_KEY, 'older');
    ss.setItem('detour:enrich', 'off');
    ss.quota = 10_000;
    ss.m.set(STORAGE_KEY, 'older'); // already stored
    expect(writeState(S(), ss as unknown as Storage)).toBe(false);
    expect(ss.getItem(STORAGE_KEY)).toBeNull();
    expect(ss.getItem('detour:enrich')).toBe('off');
  });

  it('the store flags it for the UI note', async () => {
    vi.stubGlobal('addEventListener', () => undefined);
    vi.stubGlobal('document', { addEventListener: () => undefined, visibilityState: 'visible' });
    const { startPersisting } = await import('./persist');
    startPersisting();
    useStore.setState({ hydrated: true });
    ss.quota = 1_000;
    S().loadImport(big(50), [], stats);
    await new Promise((r) => setTimeout(r, 400));
    expect(S().persistFailed).toBe(true);
    ss.quota = Infinity;
    S().setDiscover({ q: 'x' });
    await new Promise((r) => setTimeout(r, 400));
    expect(S().persistFailed).toBe(false);
  });
});
