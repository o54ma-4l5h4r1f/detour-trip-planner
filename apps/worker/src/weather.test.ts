import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import app from './index';
import { addDays } from '@detour/providers';
import { makeEnv } from './test-utils';

const today = new Date().toISOString().slice(0, 10);
let fetchMock: ReturnType<typeof vi.fn>;

function dates(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

beforeEach(() => {
  fetchMock = vi.fn(async (url: string) => {
    const u = new URL(url);
    if (u.hostname === 'api.open-meteo.com') {
      const time = dates(today, addDays(today, 15));
      return Response.json({
        daily: {
          time,
          weather_code: time.map(() => 61),
          temperature_2m_max: time.map(() => 20),
          temperature_2m_min: time.map(() => 10),
          precipitation_sum: time.map(() => 2.5),
          precipitation_probability_max: time.map(() => 70),
        },
      });
    }
    if (u.hostname === 'archive-api.open-meteo.com') {
      const time = dates(u.searchParams.get('start_date')!, u.searchParams.get('end_date')!);
      return Response.json({
        daily: {
          time,
          temperature_2m_max: time.map(() => 25),
          temperature_2m_min: time.map(() => 15),
          precipitation_sum: time.map((_, i) => (i % 10 === 0 ? 6 : 0)), // 10 % wet days
        },
      });
    }
    return new Response('?', { status: 500 });
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('/api/weather', () => {
  it('validates input', async () => {
    const env = makeEnv();
    for (const qs of ['', 'lat=1&lng=1&start=2026-13-40&days=3', 'lat=1&lng=1&start=2026-01-01&days=0', 'lat=1&lng=1&start=2026-01-01&days=99', 'lat=99&lng=1&start=2026-01-01&days=2']) {
      expect((await app.request(`/api/weather?${qs}`, {}, env)).status, qs).toBe(400);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('splits forecast and normals at the horizon, caches both', async () => {
    const env = makeEnv();
    const start = addDays(today, 14); // 14, 15 in forecast; 16, 17 beyond
    const url = `/api/weather?lat=48.137&lng=11.571&start=${start}&days=4`;
    const r = await app.request(url, {}, env);
    expect(r.status).toBe(200);
    const { days } = await r.json();
    expect(days.map((d: { source: string }) => d.source)).toEqual(['forecast', 'forecast', 'normal', 'normal']);
    expect(days[0]).toEqual({ date: start, tMaxC: 20, tMinC: 10, precipMm: 2.5, precipProb: 70, code: 61, source: 'forecast' });
    expect(days[2]).toMatchObject({ date: addDays(start, 2), tMaxC: 25, tMinC: 15, source: 'normal' });
    expect(days[2].code).toBeTypeOf('number');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // Coordinates within 2 decimals share caches.
    await app.request(`/api/weather?lat=48.1371&lng=11.5749&start=${start}&days=4`, {}, env);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(env.CACHE.store.get('wx:f:48.14,11.57')?.ttl).toBe(3 * 3600);
    expect(env.CACHE.store.get('wx:n:48.14,11.57')?.ttl).toBe(180 * 86400);
  });

  it('far-future trips only use normals', async () => {
    const env = makeEnv();
    const r = await app.request(`/api/weather?lat=10&lng=10&start=${addDays(today, 200)}&days=3`, {}, env);
    const { days } = await r.json();
    expect(days.every((d: { source: string }) => d.source === 'normal')).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]![0])).toContain('archive-api.open-meteo.com');
  });

  it('502 when the upstream fails', async () => {
    fetchMock.mockResolvedValue(new Response('x', { status: 500 }));
    const r = await app.request(`/api/weather?lat=1&lng=1&start=${today}&days=2`, {}, makeEnv());
    expect(r.status).toBe(502);
  });
});

