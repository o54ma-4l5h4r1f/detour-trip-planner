import type { PlaceDetails, PlacesProvider } from '@detour/providers';
import { MockPlacesProvider } from '@detour/providers';
import type { Place } from '@detour/shared';
import { describe, expect, it } from 'vitest';
import { place } from '../engine/testkit';
import { PhotoService } from './photos';

class MemStore {
  m = new Map<string, string>();
  getItem(k: string): string | null {
    return this.m.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.m.set(k, v);
  }
}

function fake(opts: { photos?: string[]; fail?: boolean; delay?: number } = {}) {
  const st = { calls: 0, active: 0, peak: 0 };
  const p: PlacesProvider = {
    mock: false,
    capabilities: { ratings: false, price: false, popularTimes: false, photos: true } as PlacesProvider['capabilities'],
    async details() {
      st.calls++;
      st.active++;
      st.peak = Math.max(st.peak, st.active);
      await new Promise((r) => setTimeout(r, opts.delay ?? 5));
      st.active--;
      if (opts.fail) throw new Error('down');
      return { photos: opts.photos ?? ['https://upload.wikimedia.org/x.jpg'], photoCredits: ['https://commons.wikimedia.org/wiki/File:x.jpg'] } as unknown as PlaceDetails;
    },
    async nearby() {
      return [];
    },
    async photo() {
      return new Response('');
    },
    photoUrl: (ref, w) => `${ref}?w=${w}`,
  };
  return { p, st };
}
const svc = (p: PlacesProvider, storage: MemStore | null = null, concurrency = 2) => new PhotoService({ provider: () => p, storage, concurrency });
const pl = (id: string): Place => place(id, 40, 10);

describe('photo service', () => {
  it('resolves url + credit and caches per place (one provider call)', async () => {
    const { p, st } = fake();
    const s = svc(p);
    expect(s.peekEntry(pl('a'), 96)).toBeUndefined();
    const r = await s.request(pl('a'), 96);
    expect(r).toEqual({ url: 'https://upload.wikimedia.org/x.jpg?w=96', credit: 'https://commons.wikimedia.org/wiki/File:x.jpg' });
    await s.request(pl('a'), 96);
    expect(st.calls).toBe(1);
    expect(s.peekEntry(pl('a'), 96)).toEqual(r);
  });

  it('de-duplicates in-flight lookups', async () => {
    const { p, st } = fake();
    const s = svc(p);
    await Promise.all([s.request(pl('a'), 96), s.request(pl('a'), 96), s.request(pl('a'), 96)]);
    expect(st.calls).toBe(1);
  });

  it('limits concurrency', async () => {
    const { p, st } = fake({ delay: 10 });
    const s = svc(p, null, 2);
    await Promise.all(['a', 'b', 'c', 'd', 'e', 'f'].map((i) => s.request(pl(i), 96)));
    expect(st.calls).toBe(6);
    expect(st.peak).toBe(2);
    expect(s.peak).toBe(2);
  });

  it('no photo -> null (cached); provider failure -> null but retried later', async () => {
    const none = fake({ photos: [] });
    const s1 = svc(none.p);
    expect(await s1.request(pl('a'), 96)).toBeNull();
    expect(s1.peekEntry(pl('a'), 96)).toBeNull();
    await s1.request(pl('a'), 96);
    expect(none.st.calls).toBe(1);

    const bad = fake({ fail: true });
    const s2 = svc(bad.p);
    expect(await s2.request(pl('a'), 96)).toBeNull();
    expect(s2.peekEntry(pl('a'), 96)).toBeUndefined();
    await s2.request(pl('a'), 96);
    expect(bad.st.calls).toBe(2);
  });

  it('uses the place own photo ref without asking the provider for details', async () => {
    const { p, st } = fake();
    const r = await svc(p).request({ ...pl('a'), photos: ['https://upload.wikimedia.org/own.jpg'] }, 64);
    expect(r?.url).toBe('https://upload.wikimedia.org/own.jpg?w=64');
    expect(st.calls).toBe(0);
  });

  it('persists URLs (only) in sessionStorage and restores them', async () => {
    const { p, st } = fake();
    const store = new MemStore();
    await svc(p, store).request(pl('a'), 96);
    const raw = store.getItem('detour:photos')!;
    expect(raw).toContain('upload.wikimedia.org');
    const again = svc(p, store);
    expect(again.peekEntry(pl('a'), 96)?.url).toContain('wikimedia');
    await again.request(pl('a'), 96);
    expect(st.calls).toBe(1);
  });

  it('never stores inline data: URLs (mock images) in sessionStorage', async () => {
    const store = new MemStore();
    const s = svc(new MockPlacesProvider(), store);
    const r = await s.request(pl('a'), 96);
    expect(r?.url).toMatch(/^data:image\/svg\+xml/);
    expect(store.getItem('detour:photos') ?? '').not.toContain('data:');
  });
});
