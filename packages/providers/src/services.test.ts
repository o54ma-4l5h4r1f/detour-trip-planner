import { describe, expect, it, vi } from 'vitest';
import { MemoryCache } from './core';
import { createFx } from './fx';
import { createReverseGeocoder, setGeocodeSpacing } from './geocode';
import { addDays, createWeather } from './weather';

const json = (v: unknown, status = 200): Response => new Response(JSON.stringify(v), { status });
const asFetch = (f: unknown): typeof fetch => f as typeof fetch;

describe('fx', () => {
  it('caches 12 h and validates', async () => {
    const cache = new MemoryCache();
    const f = vi.fn(async (_u: string, _i?: RequestInit) => json({ base: 'USD', date: '2026-01-01', rates: { EUR: 0.9 } }));
    const fx = createFx({ fetch: asFetch(f), cache });
    expect((await fx.rates('usd')).rates.EUR).toBe(0.9);
    await fx.rates('USD');
    expect(f).toHaveBeenCalledTimes(1);
    expect(cache.ttls.get('fx:USD')).toBe(12 * 3600);
    await expect(fx.rates('EURO')).rejects.toMatchObject({ status: 400 });
  });
});

describe('geocode', () => {
  const body = { address: { city: 'Testville', state: 'Region', country: 'Land', country_code: 'tl' } };
  it('sends no User-Agent unless asked, serialises calls', async () => {
    setGeocodeSpacing(0);
    const f = vi.fn(async (_u: string, _i?: RequestInit) => json(body));
    const g = createReverseGeocoder({ fetch: asFetch(f) });
    expect(await g.reverse(1, 2)).toEqual({ city: 'Testville', region: 'Region', country: 'Land', countryCode: 'TL' });
    const init = f.mock.calls[0]![1] as unknown as RequestInit;
    expect((init.headers as Record<string, string>)['User-Agent']).toBeUndefined();
    const g2 = createReverseGeocoder({ fetch: asFetch(f), userAgent: 'x/1' });
    await g2.reverse(3, 4);
    expect(((f.mock.calls[1]![1] as unknown as RequestInit).headers as Record<string, string>)['User-Agent']).toBe('x/1');
  });
  it('spaces upstream calls by the configured interval', async () => {
    setGeocodeSpacing(60);
    const times: number[] = [];
    const f = vi.fn(async (_u: string, _i?: RequestInit) => {
      times.push(Date.now());
      return json(body);
    });
    const g = createReverseGeocoder({ fetch: asFetch(f) });
    await Promise.all([g.reverse(5, 5), g.reverse(6, 6), g.reverse(7, 7)]);
    expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(55);
    expect(times[2]! - times[1]!).toBeGreaterThanOrEqual(55);
    setGeocodeSpacing(0);
  });
  it('batch: dedupes, caps uncached resolves, reports pending', async () => {
    setGeocodeSpacing(0);
    const f = vi.fn(async (_u: string, _i?: RequestInit) => json(body));
    const g = createReverseGeocoder({ fetch: asFetch(f) });
    const pts = Array.from({ length: 5 }, (_, i) => ({ id: `p${i}`, lat: i, lng: 0 }));
    pts.push({ id: 'dup', lat: 0.0001, lng: 0 });
    const r1 = await g.reverseBatch(pts, 3);
    expect(f).toHaveBeenCalledTimes(3);
    expect(r1.pending).toEqual(['p3', 'p4']);
    expect(Object.keys(r1.results).sort()).toEqual(['dup', 'p0', 'p1', 'p2']);
    const r2 = await g.reverseBatch(pts, 3);
    expect(r2.pending).toEqual([]);
  });
});

describe('weather', () => {
  const today = new Date().toISOString().slice(0, 10);
  it('uses forecast inside the horizon and normals beyond, no network without injected fetch', async () => {
    const f = vi.fn(async (url: string, _i?: RequestInit) => {
      const u = new URL(url);
      const range = (a: string, b: string): string[] => {
        const o: string[] = [];
        for (let d = a; d <= b; d = addDays(d, 1)) o.push(d);
        return o;
      };
      if (u.hostname === 'api.open-meteo.com') {
        const time = range(today, addDays(today, 15));
        return json({ daily: { time, weather_code: time.map(() => 3), temperature_2m_max: time.map(() => 9), temperature_2m_min: time.map(() => 1), precipitation_sum: time.map(() => 0) } });
      }
      const time = range(u.searchParams.get('start_date')!, u.searchParams.get('end_date')!);
      return json({ daily: { time, temperature_2m_max: time.map(() => 20), temperature_2m_min: time.map(() => 10), precipitation_sum: time.map(() => 0) } });
    });
    const w = createWeather({ fetch: asFetch(f), cache: new MemoryCache() });
    const days = await w.days(1, 2, addDays(today, 15), 3);
    expect(days.map((d) => d.source)).toEqual(['forecast', 'normal', 'normal']);
    expect(days[0]).toMatchObject({ tMaxC: 9, code: 3 });
    expect(days[1]).toMatchObject({ tMaxC: 20, code: 1 });
    await expect(w.days(1, 2, 'bad', 3)).rejects.toMatchObject({ status: 400 });
    await expect(w.days(1, 2, today, 99)).rejects.toMatchObject({ status: 400 });
  });
});
