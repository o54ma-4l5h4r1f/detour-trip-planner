import { describe, expect, it } from 'vitest';
import { evictCaches, purgeLegacyCaches, SessionCache } from './sessionCache';
import type { StorageLike } from './sessionCache';

class FakeStorage implements StorageLike {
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
    const total = [...this.m.entries()].filter(([x]) => x !== k).reduce((s, [, x]) => s + x.length, 0);
    if (total + v.length > this.quota) throw new Error('QuotaExceededError');
    this.m.set(k, v);
  }
  removeItem(k: string): void {
    this.m.delete(k);
  }
}

describe('SessionCache', () => {
  it('stores and expires by TTL', async () => {
    let t = 1000;
    const c = new SessionCache({ storage: new FakeStorage(), now: () => t });
    await c.put('a', 'hello', 10);
    expect(await c.get('a')).toBe('hello');
    t += 9_000;
    expect(await c.get('a')).toBe('hello');
    t += 2_000;
    expect(await c.get('a')).toBeNull();
  });

  it('evicts oldest first when over the size cap', async () => {
    let t = 0;
    const c = new SessionCache({ storage: new FakeStorage(), maxBytes: 400, now: () => ++t });
    for (const k of ['a', 'b', 'c', 'd']) await c.put(k, 'x'.repeat(80), 100);
    expect(await c.get('a')).toBeNull();
    expect(await c.get('d')).not.toBeNull();
  });

  it('survives quota errors by evicting, and never throws', async () => {
    const st = new FakeStorage();
    st.quota = 300;
    let t = 0;
    const c = new SessionCache({ storage: st, now: () => ++t });
    await c.put('a', 'x'.repeat(100), 100);
    await c.put('b', 'x'.repeat(100), 100);
    await c.put('c', 'x'.repeat(100), 100);
    expect(await c.get('c')).not.toBeNull();
    expect(await c.get('a')).toBeNull();
    await expect(c.put('huge', 'x'.repeat(5000), 100)).resolves.toBeUndefined();
  });

  it('is a silent no-op without sessionStorage (node)', async () => {
    const c = new SessionCache();
    await c.put('a', 'v', 10);
    expect(await c.get('a')).toBeNull();
    const d = new SessionCache({ storage: null });
    await d.put('a', 'v', 10);
    expect(await d.get('a')).toBeNull();
  });

  it('ignores corrupt entries', async () => {
    const st = new FakeStorage();
    st.m.set('detour:c:default:bad', '{not json');
    const c = new SessionCache({ storage: st });
    expect(await c.get('bad')).toBeNull();
  });

  it('never counts, enumerates or deletes keys outside its own prefix (the saved trip survives)', async () => {
    const st = new FakeStorage();
    let t = 0;
    st.m.set('detour:state:v1', JSON.stringify({ places: ['x'.repeat(300)] })); // no timestamp: used to be evicted first
    st.m.set('detour:enrich', 'off');
    const a = new SessionCache({ storage: st, name: 'engine', maxBytes: 400, now: () => ++t });
    const b = new SessionCache({ storage: st, name: 'engine-2', maxBytes: 400, now: () => ++t });
    for (const k of ['a', 'b', 'c', 'd', 'e']) await a.put(k, 'x'.repeat(80), 100);
    await b.put('k', 'y'.repeat(80), 100);
    expect(st.m.has('detour:state:v1')).toBe(true);
    expect(st.m.get('detour:enrich')).toBe('off');
    expect(await b.get('k')).not.toBeNull(); // a's eviction does not reach b
    a.clear();
    expect(st.m.has('detour:state:v1')).toBe(true);
    expect(await b.get('k')).not.toBeNull();
    expect([...st.m.keys()].filter((k) => k.startsWith('detour:c:engine:'))).toEqual([]);
  });

  it('refuses a prefix that could overlap app state', () => {
    expect(() => new SessionCache({ storage: new FakeStorage(), prefix: 'detour:' })).toThrow();
    expect(() => new SessionCache({ storage: new FakeStorage(), prefix: 'detour:c:' })).toThrow();
    expect(() => new SessionCache({ storage: new FakeStorage(), name: 'a:b' })).toThrow();
  });

  it('purges old-scheme entries once, without touching state or flags', () => {
    const st = new FakeStorage();
    const entry = JSON.stringify({ v: 'x', e: 9e15, t: 1 });
    st.m.set('detour:travel:1', entry);
    st.m.set('detour:osm:2', entry);
    st.m.set('detour:geo:3', entry);
    st.m.set('detour:c:engine:ok', entry);
    st.m.set('detour:state:v1', JSON.stringify({ places: [] }));
    st.m.set('detour:state:corrupt', entry); // under state:* it is never a cache entry
    st.m.set('detour:enrich', 'off');
    st.m.set('detour:photos', '{}');
    expect(purgeLegacyCaches(st)).toBe(3);
    expect([...st.m.keys()].sort()).toEqual(['detour:c:engine:ok', 'detour:enrich', 'detour:photos', 'detour:state:corrupt', 'detour:state:v1']);
  });

  it('evictCaches removes only detour:c:* entries, oldest first', () => {
    const st = new FakeStorage();
    st.m.set('detour:c:a:new', JSON.stringify({ v: 'x', e: 9e15, t: 20 }));
    st.m.set('detour:c:a:old', JSON.stringify({ v: 'x', e: 9e15, t: 10 }));
    st.m.set('detour:state:v1', '{}');
    let left = 1;
    expect(evictCaches(st, () => left-- <= 0)).toBe(1);
    expect(st.m.has('detour:c:a:old')).toBe(false);
    expect(st.m.has('detour:c:a:new')).toBe(true);
    expect(st.m.has('detour:state:v1')).toBe(true);
  });
});
