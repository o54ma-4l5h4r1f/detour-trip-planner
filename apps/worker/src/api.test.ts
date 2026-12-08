import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import app from './index';
import { setGeocodeSpacing } from '@detour/providers';
import { makeEnv, post } from './test-utils';

const json = (v: unknown, status = 200): Response =>
  new Response(JSON.stringify(v), { status, headers: { 'Content-Type': 'application/json' } });

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn(async () => json({}, 500));
  vi.stubGlobal('fetch', fetchMock);
  setGeocodeSpacing(0);
});
afterEach(() => vi.unstubAllGlobals());

const nodes = [
  { id: 'a', lat: 48.1, lng: 11.5 },
  { id: 'b', lat: 48.2, lng: 11.6 },
];

describe('basics', () => {
  it('health, unknown route, CORS', async () => {
    const env = makeEnv();
    expect(await (await app.request('/api/health', {}, env)).json()).toEqual({ ok: true });
    const nf = await app.request('/api/nope', {}, env);
    expect(nf.status).toBe(404);
    expect((await nf.json()).error.code).toBe('not_found');
    const ok = await app.request('/api/health', { headers: { Origin: 'http://localhost:5173' } }, env);
    expect(ok.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    const bad = await app.request('/api/health', { headers: { Origin: 'http://evil.example' } }, env);
    expect(bad.headers.get('access-control-allow-origin')).toBeNull();
    const custom = await app.request(
      '/api/health',
      { headers: { Origin: 'https://detour.example' } },
      makeEnv({ ALLOWED_ORIGIN: 'https://detour.example' }),
    );
    expect(custom.headers.get('access-control-allow-origin')).toBe('https://detour.example');
  });
});

describe('matrix', () => {
  it('validates input', async () => {
    const env = makeEnv({ ORS_API_KEY: 'k' });
    for (const body of [
      'not json',
      {},
      { nodes: [] },
      { nodes: [{ id: 'a', lat: 91, lng: 0 }] },
      { nodes: [{ id: 'a', lat: 1, lng: 1 }, { id: 'a', lat: 2, lng: 2 }] },
      { nodes: Array.from({ length: 61 }, (_, i) => ({ id: `n${i}`, lat: 1, lng: 1 })) },
    ]) {
      const r = await app.request('/api/matrix', post(body), env);
      expect(r.status, JSON.stringify(body).slice(0, 40)).toBe(400);
      expect((await r.json()).error.code).toBeTruthy();
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('503 routing_unconfigured without a key', async () => {
    const r = await app.request('/api/matrix', post({ nodes }), makeEnv());
    expect(r.status).toBe(503);
    expect((await r.json()).error.code).toBe('routing_unconfigured');
    const r2 = await app.request('/api/route', post({ mode: 'walk', points: [[1, 1], [2, 2]] }), makeEnv());
    expect(r2.status).toBe(503);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('maps null cells, sends key only in header, caches', async () => {
    const env = makeEnv({ ORS_API_KEY: 'SECRET' });
    fetchMock.mockImplementation(async (url: string) =>
      url.includes('foot-walking')
        ? json({ durations: [[0, null], [100, 0]], distances: [[0, null], [120, 0]] })
        : json({ durations: [[0, 30], [null, 0]], distances: [[0, 400], [null, 0]] }),
    );
    const r = await app.request('/api/matrix', post({ nodes }), env);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({
      ids: ['a', 'b'],
      walkSec: [[0, null], [100, 0]],
      driveSec: [[0, 30], [null, 0]],
      walkM: [[0, null], [120, 0]],
      driveM: [[0, 400], [null, 0]],
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).not.toContain('SECRET');
    expect((init.headers as Record<string, string>).Authorization).toBe('SECRET');
    // Same coords (within 5 decimals) -> cache hit, no new upstream call.
    const again = await app.request(
      '/api/matrix',
      post({ nodes: [{ id: 'x', lat: 48.100001, lng: 11.5 }, { id: 'y', lat: 48.2, lng: 11.6 }] }),
      env,
    );
    expect(again.status).toBe(200);
    expect((await again.json()).ids).toEqual(['x', 'y']);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('upstream failure -> 502 without leaking the body', async () => {
    const env = makeEnv({ ORS_API_KEY: 'SECRET' });
    fetchMock.mockResolvedValue(new Response('bad key SECRET', { status: 403 }));
    const r = await app.request('/api/matrix', post({ nodes }), env);
    expect(r.status).toBe(502);
    const text = JSON.stringify(await r.json());
    expect(text).not.toContain('SECRET');
    expect(JSON.parse(text).error.code).toBe('upstream_error');
  });

  it('splits large matrices into row chunks', async () => {
    const env = makeEnv({ ORS_API_KEY: 'k' });
    const big = Array.from({ length: 60 }, (_, i) => ({ id: `n${i}`, lat: 10 + i / 1000, lng: 20 }));
    fetchMock.mockImplementation(async (_u: string, init: RequestInit) => {
      const b = JSON.parse(init.body as string);
      const rows = (b.sources ?? Array.from({ length: 60 }, (_, i) => i)).map(() => Array(60).fill(1));
      return json({ durations: rows, distances: rows });
    });
    const r = await app.request('/api/matrix', post({ nodes: big }), env);
    expect(r.status).toBe(200);
    expect((await r.json()).walkSec).toHaveLength(60);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});

describe('route', () => {
  it('validates and returns lat/lng geometry, cached', async () => {
    const env = makeEnv({ ORS_API_KEY: 'k' });
    expect((await app.request('/api/route', post({ mode: 'bike', points: [[1, 1], [2, 2]] }), env)).status).toBe(400);
    expect((await app.request('/api/route', post({ mode: 'walk', points: [[1, 1]] }), env)).status).toBe(400);
    expect((await app.request('/api/route', post({ mode: 'walk', points: [[1, 1], [2, 200]] }), env)).status).toBe(400);
    fetchMock.mockResolvedValue(
      json({
        features: [
          {
            geometry: { coordinates: [[11.5, 48.1], [11.6, 48.2]] },
            properties: { summary: { distance: 900, duration: 700 }, segments: [{ distance: 900, duration: 700 }] },
          },
        ],
      }),
    );
    const req = post({ mode: 'walk', points: [[48.1, 11.5], [48.2, 11.6]] });
    const r = await app.request('/api/route', req, env);
    expect(await r.json()).toEqual({
      durationSec: 700,
      distanceM: 900,
      geometry: [[48.1, 11.5], [48.2, 11.6]],
      legs: [{ durationSec: 700, distanceM: 900 }],
    });
    await app.request('/api/route', req, env);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('geocode', () => {
  const nominatim = { address: { town: 'Bled', state: 'Upper Carniola', country: 'Slovenia', country_code: 'si' } };

  it('reverse: validates, parses, caches by 3-decimal coords', async () => {
    const env = makeEnv();
    expect((await app.request('/api/geocode/reverse?lat=x&lng=1', {}, env)).status).toBe(400);
    expect((await app.request('/api/geocode/reverse?lat=1', {}, env)).status).toBe(400);
    fetchMock.mockImplementation(async () => json(nominatim));
    const r = await app.request('/api/geocode/reverse?lat=46.3683&lng=14.1146', {}, env);
    expect(await r.json()).toEqual({ city: 'Bled', region: 'Upper Carniola', country: 'Slovenia', countryCode: 'SI' });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('zoom=10');
    expect(url).toContain('accept-language=en');
    expect((init.headers as Record<string, string>)['User-Agent']).toBe('detour-trip-planner/0.1');
    await app.request('/api/geocode/reverse?lat=46.3684&lng=14.1148', {}, env);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('batch: dedupes, resolves at most 8 uncached, rest pending', async () => {
    const env = makeEnv();
    fetchMock.mockImplementation(async () => json(nominatim));
    const points = Array.from({ length: 12 }, (_, i) => ({ id: `p${i}`, lat: 10 + i, lng: 20 }));
    points.push({ id: 'dup', lat: 10.0001, lng: 20 }); // same rounded coord as p0
    const r = await app.request('/api/geocode/reverse-batch', post({ points }), env);
    const body = await r.json();
    expect(fetchMock).toHaveBeenCalledTimes(8);
    expect(Object.keys(body.results).sort()).toEqual(['dup', 'p0', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'].sort());
    expect(body.pending).toEqual(['p8', 'p9', 'p10', 'p11']);
    // Second call: cached ones are free, remaining 4 resolve.
    const r2 = await (await app.request('/api/geocode/reverse-batch', post({ points }), env)).json();
    expect(fetchMock).toHaveBeenCalledTimes(12);
    expect(r2.pending).toEqual([]);
    expect(Object.keys(r2.results)).toHaveLength(13);
    expect((await app.request('/api/geocode/reverse-batch', post({ points: [] }), env)).status).toBe(400);
  });

  it('batch: upstream failure leaves ids pending', async () => {
    fetchMock.mockImplementation(async () => json({}, 429));
    const r = await app.request('/api/geocode/reverse-batch', post({ points: [{ id: 'a', lat: 1, lng: 1 }] }), makeEnv());
    expect(await r.json()).toEqual({ results: {}, pending: ['a'] });
  });
});

describe('fx', () => {
  it('validates base, fetches and caches', async () => {
    const env = makeEnv();
    expect((await app.request('/api/fx?base=EURO', {}, env)).status).toBe(400);
    fetchMock.mockResolvedValue(json({ amount: 1, base: 'USD', date: '2026-12-07', rates: { EUR: 0.9 } }));
    const r = await app.request('/api/fx?base=usd', {}, env);
    expect(await r.json()).toEqual({ base: 'USD', date: '2026-12-07', rates: { EUR: 0.9 } });
    await app.request('/api/fx?base=USD', {}, env);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(env.CACHE.store.get('fx:USD')?.ttl).toBe(12 * 3600);
  });
});

describe('share', () => {
  it('round-trips a trip', async () => {
    const env = makeEnv();
    const trip = { places: [{ id: 'a', name: 'Café' }], n: 1 };
    const r = await app.request('/api/share', post(trip), env);
    expect(r.status).toBe(201);
    const { id, expiresAt } = await r.json();
    expect(id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(new Date(expiresAt).getTime()).toBeGreaterThan(Date.now() + 89 * 86400_000);
    expect(env.SHARES.store.get(`share:${id}`)?.ttl).toBe(90 * 86400);
    const g = await app.request(`/api/share/${id}`, {}, env);
    expect(await g.json()).toEqual(trip);
  });

  it('rejects bad ids, missing ids, non-objects, oversize', async () => {
    const env = makeEnv();
    expect((await app.request('/api/share/short', {}, env)).status).toBe(400);
    expect((await app.request('/api/share/rl:share:abcdefghijkl', {}, env)).status).toBe(400);
    const missing = await app.request(`/api/share/${'A'.repeat(22)}`, {}, env);
    expect(missing.status).toBe(404);
    expect((await app.request('/api/share', post([1, 2]), env)).status).toBe(400);
    expect((await app.request('/api/share', post('"str"'), env)).status).toBe(400);
    expect((await app.request('/api/share', post('{nope'), env)).status).toBe(400);
    const big = await app.request('/api/share', post({ blob: 'x'.repeat(513 * 1024) }), env);
    expect(big.status).toBe(413);
    expect((await big.json()).error.code).toBe('too_large');
  });

  it('rate limits creation per IP', async () => {
    const env = makeEnv();
    const h = { 'CF-Connecting-IP': '203.0.113.9' };
    for (let i = 0; i < 20; i++) expect((await app.request('/api/share', post({ i }, h), env)).status).toBe(201);
    const r = await app.request('/api/share', post({ i: 21 }, h), env);
    expect(r.status).toBe(429);
    expect((await r.json()).error.code).toBe('rate_limited');
    const other = await app.request('/api/share', post({ i: 1 }, { 'CF-Connecting-IP': '203.0.113.10' }), env);
    expect(other.status).toBe(201);
  });
});

describe('places routes (mock)', () => {
  it('validates nearby and returns mock-flagged payloads', async () => {
    const env = makeEnv();
    for (const body of [
      {},
      { lat: 1, lng: 1 },
      { lat: 1, lng: 1, radiusM: 5 },
      { lat: 1, lng: 1, radiusM: 1000, categories: ['pizza'] },
      { lat: 1, lng: 1, radiusM: 1000, minRating: 9 },
      { lat: 1, lng: 1, radiusM: 1000, openAfter21: 'yes' },
    ]) {
      expect((await app.request('/api/places/nearby', post(body), env)).status).toBe(400);
    }
    const r = await app.request('/api/places/nearby', post({ lat: 48.1, lng: 11.5, radiusM: 1500, limit: 10 }), env);
    const body = await r.json();
    expect(body.mock).toBe(true);
    expect(body.places.length).toBeGreaterThan(0);
    expect(body.places.every((p: { mock: boolean }) => p.mock === true)).toBe(true);
  });

  it('details, details-batch and photo', async () => {
    const env = makeEnv();
    expect((await app.request('/api/places/details', post({}), env)).status).toBe(400);
    expect((await app.request('/api/places/details', post({ name: 'x', lat: 1 }), env)).status).toBe(400);
    const d = await (await app.request('/api/places/details', post({ name: 'Old Town Café', ftid: '0x1:0x2' }), env)).json();
    expect(d.place.coords).toBeNull();
    expect(d.place.resolved).toBe(false);
    expect(d.mock).toBe(true);
    const batch = await (
      await app.request('/api/places/details-batch', post({ refs: [{ name: 'A' }, { name: 'B', lat: 1, lng: 2 }] }), env)
    ).json();
    expect(batch.places).toHaveLength(2);
    expect(batch.places[1].coords).toEqual({ lat: 1, lng: 2 });
    const tooMany = Array.from({ length: 51 }, () => ({ name: 'x' }));
    expect((await app.request('/api/places/details-batch', post({ refs: tooMany }), env)).status).toBe(400);

    const ref = d.place.photos[0];
    const ph = await app.request(`/api/photo/${ref}?w=300`, {}, env);
    expect(ph.status).toBe(200);
    expect(ph.headers.get('content-type')).toContain('image/svg+xml');
    expect(ph.headers.get('cache-control')).toContain('max-age=31536000');
    expect((await app.request(`/api/photo/${ref}?w=5`, {}, env)).status).toBe(400);
    expect((await app.request('/api/photo/mock-zzz-00000000-0', {}, env)).status).toBe(404);
  });
});
