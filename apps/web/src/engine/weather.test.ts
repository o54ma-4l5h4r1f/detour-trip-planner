import { MemoryCache } from '@detour/providers';
import type { WeatherProvider } from '@detour/providers';
import { describe, expect, it } from 'vitest';
import { stay } from './testkit';
import { WEATHER_COLOUR, weatherLabel, WeatherStore } from './weather';

const fake = (): WeatherProvider & { calls: unknown[][] } => {
  const calls: unknown[][] = [];
  return {
    calls,
    async days(lat, lng, start, count) {
      calls.push([lat, lng, start, count]);
      return Array.from({ length: count }, (_, i) => ({
        date: `${start.slice(0, 8)}${String(Number(start.slice(8)) + i).padStart(2, '0')}`,
        tMaxC: 20.4 + i,
        tMinC: 10,
        precipMm: 0,
        code: [0, 2, 61, 95][i % 4]!,
        source: 'forecast' as const,
      }));
    },
  };
};

describe('weather', () => {
  it('maps WMO codes to the prototype vocabulary', () => {
    expect(weatherLabel(0)).toBe('Clear');
    expect(weatherLabel(2)).toBe('Partly cloudy');
    expect(weatherLabel(3)).toBe('Cloudy');
    expect(weatherLabel(45)).toBe('Fog');
    expect(weatherLabel(61)).toBe('Rain');
    expect(weatherLabel(80)).toBe('Showers');
    expect(weatherLabel(73)).toBe('Snow');
    expect(weatherLabel(99)).toBe('Storm');
    expect(WEATHER_COLOUR.Clear).toBe('#e3a81a');
    expect(WEATHER_COLOUR.Showers).toBe('#3f7fd6');
  });

  it('fetches per start-stay location, merges runs, caches across stores', async () => {
    const w = fake();
    const cache = new MemoryCache();
    const stays = [stay('a', 40.001, 10.001, 0), stay('b', 41.2, 11.2, 1)];
    const s = new WeatherStore({ weather: w, cache });
    const out = await s.forTrip(stays, '2030-03-04', 4);
    // day0 starts at night 0 (a), day1 at night 0 (a), day2 at night 1 (b), day3 at night 2 (b)
    expect(w.calls).toEqual([[40, 10, '2030-03-04', 2], [41.2, 11.2, '2030-03-06', 2]]);
    expect(out[0]).toMatchObject({ tMaxC: 20, label: 'Clear', colour: '#e3a81a', source: 'forecast' });
    expect(out[2]!.label).toBe('Clear');
    const w2 = fake();
    await new WeatherStore({ weather: w2, cache }).forTrip(stays, '2030-03-04', 4);
    expect(w2.calls.length).toBe(0);
  });

  it('failure yields nulls', async () => {
    const s = new WeatherStore({ weather: { days: async () => Promise.reject(new Error('x')) } });
    expect(await s.forTrip([stay('a', 1, 1)], '2030-03-04', 2)).toEqual([null, null]);
  });
});
