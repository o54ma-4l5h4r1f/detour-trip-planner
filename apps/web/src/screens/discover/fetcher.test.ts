import type { NearbyQuery, PlaceDetails } from '@detour/providers';
import { describe, expect, it } from 'vitest';
import { CandidateFetcher, type FetchSnapshot } from './fetcher';
import { CENTER, det } from './testkit';

const tick = async (n = 3) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};
const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => (resolve = res));
  return { promise, resolve };
};

type Answer = PlaceDetails[] | Error | Promise<PlaceDetails[]>;
const GROUPS = [['culture'], ['food'], ['shopping']] as const;

/** `script(category, nth call for it)` decides each answer. */
function setup(script: (cat: string, nth: number) => Answer, over: Partial<ConstructorParameters<typeof CandidateFetcher>[0]> = {}) {
  const calls: NearbyQuery[] = [];
  const nth = new Map<string, number>();
  const waits: number[] = [];
  const f = new CandidateFetcher({
    provider: () => ({
      async nearby(q) {
        calls.push(q);
        const cat = q.categories?.[0] ?? '';
        const n = nth.get(cat) ?? 0;
        nth.set(cat, n + 1);
        const a = script(cat, n);
        if (a instanceof Error) throw a;
        return a;
      },
    }),
    groups: GROUPS,
    debounceMs: 0,
    sleep: async (ms) => void waits.push(ms),
    backoffMs: [10, 20],
    ...over,
  });
  const seen: FetchSnapshot[] = [];
  f.subscribe(() => seen.push(f.getSnapshot()));
  return { f, calls, waits, seen };
}
const one = (name: string) => [det({ name })];
const ok = (cat: string): Answer => one(`${cat} place`);

describe('fetch state machine', () => {
  it('loading, groups arrive one by one (partial), then ready; per (cell, bucket) one fetch', async () => {
    const { f, calls, seen } = setup((c) => ok(c));
    f.request(CENTER, 5);
    expect(f.getSnapshot()).toMatchObject({ status: 'loading', items: [], partial: false, total: 3 });
    expect(f.getSnapshot().startedAt).not.toBeNull();
    await tick();
    expect(f.getSnapshot()).toMatchObject({ status: 'ready', partial: false, startedAt: null, done: 3, missing: [] });
    expect(f.getSnapshot().items.map((d) => d.name)).toEqual(['culture place', 'food place', 'shopping place']);
    // the first group was visible while the others were still loading
    expect(seen.some((s) => s.status === 'loading' && s.partial && s.items.length === 1)).toBe(true);
    expect(calls.map((c) => c.categories)).toEqual([['culture'], ['food'], ['shopping']]);
    expect(calls[0]).toMatchObject({ radiusM: 5000, limit: 150 });
    f.request(CENTER, 4);
    f.request(CENTER, 1); // smaller bucket: covered by the complete one
    expect(calls).toHaveLength(3);
    expect(f.getSnapshot().status).toBe('ready');
  });
  it('a larger bucket shows the smaller one as partial while it loads', async () => {
    const big = deferred<PlaceDetails[]>();
    const { f, calls } = setup((c, n) => (n === 0 ? ok(c) : big.promise));
    f.request(CENTER, 2);
    await tick();
    f.request(CENTER, 9);
    expect(f.getSnapshot()).toMatchObject({ status: 'loading', partial: true });
    expect(f.getSnapshot().items).toHaveLength(3);
    big.resolve(one('wide'));
    await tick();
    expect(f.getSnapshot()).toMatchObject({ status: 'ready', partial: false });
    expect(calls.map((c) => c.radiusM)).toEqual([2000, 2000, 2000, 10000, 10000, 10000]);
  });
  it('ignores a stale response', async () => {
    const slow = deferred<PlaceDetails[]>();
    const { f } = setup((c, n) => (c === 'culture' && n === 0 ? slow.promise : ok(`fresh ${c}`)));
    f.request(CENTER, 2);
    await tick();
    f.request({ lat: CENTER.lat + 1, lng: CENTER.lng }, 2);
    await tick();
    slow.resolve(one('stale'));
    await tick();
    expect(f.getSnapshot().items.map((d) => d.name)).not.toContain('stale');
    expect(f.getSnapshot().items).toHaveLength(3);
  });
  it('all groups failing: two automatic retries with back-off, then the error; Retry starts over', async () => {
    let healthy = false;
    const { f, calls, waits } = setup((c) => (healthy ? ok(c) : new Error('busy')));
    f.request(CENTER, 2);
    await tick(8);
    expect(calls).toHaveLength(9); // 3 groups x (first try + 2 retries)
    expect(waits).toEqual([10, 20]);
    expect(f.getSnapshot()).toMatchObject({ status: 'error', error: 'busy', startedAt: null, attempt: 2 });
    f.request(CENTER, 2); // same key: no silent restart
    expect(calls).toHaveLength(9);
    healthy = true;
    f.retry();
    expect(f.getSnapshot().status).toBe('loading');
    await tick();
    expect(f.getSnapshot()).toMatchObject({ status: 'ready', done: 3 });
    expect(calls).toHaveLength(12);
  });
  it('failing then succeeding without user action', async () => {
    const { f, calls, waits } = setup((c, n) => (c === 'food' && n === 0 ? new Error('x') : ok(c)));
    f.request(CENTER, 2);
    await tick(6);
    expect(f.getSnapshot()).toMatchObject({ status: 'ready', done: 3, missing: [], error: null });
    expect(calls.filter((c) => c.categories?.[0] === 'food')).toHaveLength(2);
    expect(waits).toEqual([10]);
  });
  it('a group that never works leaves the rest usable and named as missing; Retry asks only for it', async () => {
    let shopOk = false;
    const { f, calls } = setup((c) => (c === 'shopping' && !shopOk ? new Error('too big') : ok(c)));
    f.request(CENTER, 2);
    await tick(8);
    expect(f.getSnapshot()).toMatchObject({ status: 'ready', partial: true, missing: ['shopping'], done: 2 });
    expect(f.getSnapshot().items).toHaveLength(2);
    const before = calls.length;
    shopOk = true;
    f.retry();
    await tick();
    expect(calls.slice(before).map((c) => c.categories?.[0])).toEqual(['shopping']);
    expect(f.getSnapshot()).toMatchObject({ status: 'ready', partial: false, missing: [], done: 3 });
  });
  it('a group that does not answer in time is skipped and used when it arrives', async () => {
    const late = deferred<PlaceDetails[]>();
    const { f } = setup((c, n) => (c === 'food' && n === 0 ? late.promise : ok(c)), { groupTimeoutMs: 5, backoffMs: [] });
    f.request(CENTER, 2);
    await new Promise((r) => setTimeout(r, 30));
    expect(f.getSnapshot()).toMatchObject({ status: 'ready', partial: true, missing: ['food'] });
    late.resolve(one('food late'));
    await tick();
    expect(f.getSnapshot()).toMatchObject({ status: 'ready', partial: false, missing: [] });
    expect(f.getSnapshot().items.map((d) => d.name)).toContain('food late');
  });
  it('keeps a complete result in the session cache', async () => {
    const store = new Map<string, string>();
    const cache = { get: async (k: string) => store.get(k) ?? null, put: async (k: string, v: string) => void store.set(k, v) };
    const a = setup((c) => ok(c), { cache });
    a.f.request(CENTER, 2);
    await tick();
    const b = setup(() => new Error('no network needed'), { cache });
    b.f.request(CENTER, 2);
    await tick();
    expect(b.calls).toHaveLength(0);
    expect(b.f.getSnapshot()).toMatchObject({ status: 'ready', done: 3 });
    expect(b.f.getSnapshot().items).toHaveLength(3);
  });
});
