import { SOURCE_IDS, type NearbyQuery, type PlaceDetails, type SourceId, type SourceStatus, type StreamHandlers, type StreamView } from '@detour/providers';
import { describe, expect, it } from 'vitest';
import { CandidateFetcher, type FetchSnapshot } from './fetcher';
import { CENTER, det } from './testkit';

const tick = async (n = 4) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};
const st = (id: SourceId, state: SourceStatus['state'], count = 0, partial = false): SourceStatus => ({ id, state, count, partial, firstMs: null, endMs: null });
const view = (items: PlaceDetails[], s: Partial<Record<SourceId, SourceStatus['state']>>, counts: Partial<Record<SourceId, number>> = {}): StreamView => ({
  items,
  statuses: Object.fromEntries(SOURCE_IDS.map((id) => [id, st(id, s[id] ?? 'pending', counts[id] ?? 0)])) as Record<SourceId, SourceStatus>,
});

function setup(script: (q: NearbyQuery, h: StreamHandlers, call: number) => Promise<StreamView>, over: Partial<ConstructorParameters<typeof CandidateFetcher>[0]> = {}) {
  let calls = 0;
  const queries: NearbyQuery[] = [];
  const aborted: boolean[] = [];
  const f = new CandidateFetcher({
    provider: () => ({
      nearby: async () => [],
      nearbyStream: (q, h = {}) => {
        queries.push(q);
        const n = calls++;
        h.signal?.addEventListener('abort', () => aborted.push(true));
        return script(q, h, n);
      },
    }),
    debounceMs: 0,
    ...over,
  });
  const seen: FetchSnapshot[] = [];
  f.subscribe(() => seen.push(f.getSnapshot()));
  return { f, queries, aborted, seen };
}
const A = [det({ name: 'A one' })];
const B = [...A, det({ name: 'B two' })];

describe('fetcher with a streaming provider', () => {
  it('first paint while the rest is pending, grows, ends ready with every source terminal; one query', async () => {
    const { f, queries, seen } = setup(async (_q, h) => {
      h.onBatch?.('wikipedia', A, view(A, { wikipedia: 'ok' }, { wikipedia: 1 }));
      await tick(2);
      h.onBatch?.('wikidata', B, view(B, { wikipedia: 'ok', wikidata: 'ok' }, { wikipedia: 1, wikidata: 2 }));
      await tick(2);
      return view(B, { wikipedia: 'ok', wikidata: 'ok', nominatim: 'empty', overpass: 'empty' }, { wikipedia: 1, wikidata: 2 });
    });
    f.request(CENTER, 5);
    expect(f.getSnapshot()).toMatchObject({ status: 'loading', items: [] });
    await tick(12);
    expect(queries).toHaveLength(1);
    expect(queries[0]).toMatchObject({ radiusM: 5000, limit: 500 });
    expect(seen.some((s) => s.status === 'loading' && s.items.length === 1 && s.sources.some((x) => x.state === 'pending'))).toBe(true);
    expect(f.getSnapshot()).toMatchObject({ status: 'ready', partial: false, done: 4, total: 4, startedAt: null });
    expect(f.getSnapshot().items).toHaveLength(2);
    // complete: a smaller radius is served from memory
    f.request(CENTER, 2);
    await tick();
    expect(queries).toHaveLength(1);
    expect(f.getSnapshot().sources.map((s) => s.state)).toEqual(['ok', 'ok', 'empty', 'empty']);
  });

  it('a failed optional source ends ready with the gap named; Retry asks again (and only then)', async () => {
    let healthy = false;
    const { f, queries } = setup(async () =>
      healthy
        ? view(B, { wikipedia: 'ok', wikidata: 'ok', nominatim: 'ok', overpass: 'ok' }, { wikidata: 2 })
        : { ...view(A, { wikipedia: 'ok', wikidata: 'failed', nominatim: 'ok', overpass: 'ok' }, { wikipedia: 1 }), degraded: true },
    );
    f.request(CENTER, 5);
    await tick(8);
    expect(f.getSnapshot()).toMatchObject({ status: 'ready', partial: true, degraded: true });
    expect(f.getSnapshot().sources.find((s) => s.id === 'wikidata')?.state).toBe('failed');
    healthy = true;
    f.retry();
    expect(f.getSnapshot().status).toBe('loading');
    await tick(8);
    expect(queries).toHaveLength(2);
    expect(f.getSnapshot()).toMatchObject({ status: 'ready', partial: false });
    expect(f.getSnapshot().items).toHaveLength(2);
  });

  it('a failed Overpass (the bonus source) is no degradation: ready, not partial, remembered, no Retry needed', async () => {
    const { f, queries } = setup(async () => ({ ...view(B, { wikipedia: 'ok', wikidata: 'ok', nominatim: 'ok', overpass: 'failed' }, { wikidata: 2 }), degraded: false, everydayCoverage: 'good' as const }));
    f.request(CENTER, 5);
    await tick(8);
    expect(f.getSnapshot()).toMatchObject({ status: 'ready', partial: false, degraded: false, everydayCoverage: 'good' });
    f.request({ ...CENTER }, 4);
    await tick();
    expect(queries).toHaveLength(1); // served from memory
    f.retry(); // nothing to retry
    expect(f.getSnapshot().status).toBe('ready');
  });

  it('thin everyday coverage is carried to the screen and makes Retry ask again', async () => {
    let n = 0;
    const { f, queries } = setup(async () => ({ ...view(A, { wikipedia: 'ok', wikidata: 'ok', nominatim: 'ok', overpass: 'failed' }, { wikidata: 1 }), everydayCoverage: n++ === 0 ? ('thin' as const) : ('good' as const) }));
    f.request(CENTER, 5);
    await tick(8);
    expect(f.getSnapshot().everydayCoverage).toBe('thin');
    f.retry();
    await tick(8);
    expect(queries).toHaveLength(2);
    expect(f.getSnapshot().everydayCoverage).toBe('good');
  });

  it('every source failing and nothing to show: error with Retry (never an endless spinner)', async () => {
    const { f } = setup(async () => view([], { wikipedia: 'failed', wikidata: 'failed', nominatim: 'failed', overpass: 'failed' }));
    f.request(CENTER, 5);
    await tick(8);
    expect(f.getSnapshot()).toMatchObject({ status: 'error', startedAt: null });
    expect(f.getSnapshot().error).toBeTruthy();
    f.retry();
    expect(f.getSnapshot().status).toBe('loading');
  });

  it('sources that are all fine but find nothing: ready with no items, not an error', async () => {
    const { f } = setup(async () => view([], { wikipedia: 'empty', wikidata: 'empty', nominatim: 'empty', overpass: 'empty' }));
    f.request(CENTER, 2);
    await tick(8);
    expect(f.getSnapshot()).toMatchObject({ status: 'ready', items: [] });
  });

  it('the hard stop ends a provider that never returns: unfinished sources count as failed', async () => {
    const { f, aborted } = setup(
      (_q, h) => {
        h.onBatch?.('wikipedia', A, view(A, { wikipedia: 'ok' }, { wikipedia: 1 }));
        return new Promise<StreamView>(() => undefined);
      },
      { streamTimeoutMs: 20 },
    );
    f.request(CENTER, 5);
    await new Promise((r) => setTimeout(r, 60));
    expect(aborted).toEqual([true]);
    // the provider never resolved; the screen is still loading from the user's point of view only until the stop
    // fires, after which the last known view is final
    expect(f.getSnapshot().status).toBe('ready');
    expect(f.getSnapshot().sources.filter((s) => s.state === 'failed')).toHaveLength(3);
    expect(f.getSnapshot().items).toHaveLength(1);
  });

  it('leaving (cancel) or a new area aborts the running query; a stale answer is ignored; an unfinished load restarts on return', async () => {
    let release!: (v: StreamView) => void;
    const { f, aborted } = setup(() => new Promise<StreamView>((r) => (release = r)));
    f.request(CENTER, 5);
    await tick();
    f.cancel();
    expect(aborted).toEqual([true]);
    expect(f.getSnapshot().status).toBe('idle');
    release(view(A, { wikipedia: 'ok', wikidata: 'ok', nominatim: 'ok', overpass: 'ok' }));
    await tick();
    expect(f.getSnapshot().items).toEqual([]); // stale
    f.request(CENTER, 5); // back: runs again
    await tick();
    expect(f.getSnapshot().status).toBe('loading');
    f.request({ lat: CENTER.lat + 1, lng: CENTER.lng }, 5);
    expect(aborted).toHaveLength(2);
    f.dispose();
  });
});
