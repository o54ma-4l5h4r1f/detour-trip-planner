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
const svc = (p: PlacesProvider, storage: MemStore | null = null, concurrency = 2) => new PhotoService({ provider: () => p, storage, concurrency, allowed: () => true });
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

  it('gate closed: no provider request, nothing cached, asked again once allowed', async () => {
    const { p, st } = fake();
    let ok = false;
    const s = new PhotoService({ provider: () => p, concurrency: 2, allowed: () => ok });
    expect(await s.request(pl('a'), 96)).toBeNull();
    expect(st.calls).toBe(0);
    expect(s.peekEntry(pl('a'), 96)).toBeUndefined();
    ok = true;
    expect((await s.request(pl('a'), 96))?.url).toContain('x.jpg');
    expect(st.calls).toBe(1);
  });

  it('gate closed: photos already on the place are still not requested by the service (the thumb is gated too) but cost no provider call when open', async () => {
    const { p, st } = fake();
    let ok = true;
    const s = new PhotoService({ provider: () => p, allowed: () => ok });
    const r = await s.request({ ...pl('a'), photos: ['https://upload.wikimedia.org/own.jpg'] }, 64);
    expect(r?.url).toBe('https://upload.wikimedia.org/own.jpg?w=64');
    expect(st.calls).toBe(0);
    ok = false;
    expect(await s.request(pl('b'), 64)).toBeNull();
    expect(st.calls).toBe(0);
  });

  it('halt(): queued lookups are dropped, in-flight results are not cached, fetched data stays', async () => {
    const { p, st } = fake({ delay: 20 });
    let ok = true;
    const s = new PhotoService({ provider: () => p, concurrency: 1, allowed: () => ok });
    const first = s.request(pl('a'), 96);
    await first;
    const q = [s.request(pl('b'), 96), s.request(pl('c'), 96), s.request(pl('d'), 96)];
    ok = false;
    s.halt();
    await Promise.all(q);
    expect(st.calls).toBeLessThanOrEqual(2); // at most the one already in flight
    expect(s.peekEntry(pl('a'), 96)?.url).toContain('x.jpg');
    expect(s.peekEntry(pl('c'), 96)).toBeUndefined();
    expect(s.peekEntry(pl('d'), 96)).toBeUndefined();
  });

  it('no per-card queries while the enricher batch is pending: waits, then reuses the photo it left on the place', async () => {
    const { p, st } = fake();
    let release!: (pl: Place | undefined) => void;
    const gate = new Promise<Place | undefined>((r) => (release = r));
    const s = new PhotoService({ provider: () => p, allowed: () => true, batch: () => gate });
    const reqs = ['a', 'b', 'c', 'd'].map((id) => s.request(pl(id), 96));
    await new Promise((r) => setTimeout(r, 30));
    expect(st.calls).toBe(0);
    release({ ...pl('a'), photos: ['https://upload.wikimedia.org/batch.jpg'] });
    const out = await Promise.all(reqs);
    expect(out[0]?.url).toContain('batch.jpg');
    expect(out[1]?.url).toContain('batch.jpg'); // the stub returns the same place for all: no provider call either way
    expect(st.calls).toBe(0);
  });

  it('batch done without a photo: one per-card lookup of its own; the answer is final only when the details are final', async () => {
    const { p, st } = fake({ photos: [] });
    let final = false;
    const store = new MemStore();
    const s = new PhotoService({ provider: () => p, storage: store, allowed: () => true, batch: (x) => Promise.resolve(x), final: () => final });
    expect(await s.request(pl('a'), 96)).toBeNull();
    expect(st.calls).toBe(1);
    expect(s.peekEntry(pl('a'), 96)).toBeUndefined(); // transient: not cached as "no photo"
    final = true;
    expect(await s.request(pl('a'), 96)).toBeNull();
    expect(s.peekEntry(pl('a'), 96)).toBeNull(); // done / none and nothing found: final
    expect(store.getItem('detour:photos')).toContain('null');
  });

  it('a stopped details track caches nothing as "no photo"; after recovery the photo appears', async () => {
    const { p } = fake({ photos: [] });
    const store = new MemStore();
    let status: 'error' | 'done' = 'error';
    let found: string[] = [];
    const prov: PlacesProvider = { ...p, details: async () => ({ photos: found, photoCredits: [] }) as unknown as PlaceDetails };
    const s = new PhotoService({ provider: () => prov, storage: store, allowed: () => true, batch: (x) => Promise.resolve(x), final: () => status === 'done' });
    expect(await s.request(pl('a'), 96)).toBeNull();
    expect(s.peekEntry(pl('a'), 96)).toBeUndefined();
    expect(store.getItem('detour:photos') ?? '').not.toContain('null');
    status = 'done';
    found = ['https://upload.wikimedia.org/late.jpg'];
    expect((await s.request(pl('a'), 96))?.url).toContain('late.jpg');
  });

  it('a card waiting for the enricher batch does not hold a slot: other cards still load (paused enricher)', async () => {
    const { p, st } = fake();
    const never = new Promise<Place | undefined>(() => undefined);
    const s = new PhotoService({ provider: () => p, allowed: () => true, concurrency: 1, batch: (x) => (x.id === 'w' ? never : null) });
    void s.request(pl('w'), 96);
    const r = await Promise.race([s.request(pl('b'), 96), new Promise((res) => setTimeout(() => res('starved'), 300))]);
    expect(r).not.toBe('starved');
    expect((r as { url: string }).url).toContain('x.jpg');
    expect(st.calls).toBe(1);
  });

  it('halt(): queued jobs are dropped without running (counters stay honest)', async () => {
    const { p, st } = fake({ delay: 20 });
    const s = new PhotoService({ provider: () => p, concurrency: 1, allowed: () => true });
    const reqs = ['a', 'b', 'c', 'd'].map((id) => s.request(pl(id), 96));
    await new Promise((r) => setTimeout(r, 0));
    s.halt();
    await Promise.all(reqs);
    expect(s.lookups).toBe(1);
    expect(s.peak).toBe(1);
    expect(st.calls).toBe(1);
  });
});
