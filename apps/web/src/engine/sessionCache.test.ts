import { describe, expect, it } from 'vitest';
import { SessionCache } from './sessionCache';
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
    st.m.set('detour:bad', '{not json');
    const c = new SessionCache({ storage: st });
    expect(await c.get('bad')).toBeNull();
  });
});
