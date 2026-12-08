import type { KeyValueCache, WeatherProvider } from '@detour/providers';
import { stayForNight } from '@detour/shared';
import type { Stay, WeatherDay } from '@detour/shared';

export type WeatherLabel = 'Clear' | 'Partly cloudy' | 'Cloudy' | 'Hazy' | 'Showers' | 'Rain' | 'Snow' | 'Storm' | 'Fog';

/** Prototype dot colours (Clear, Partly cloudy, Showers, Hazy) plus fitting ones for the rest. */
export const WEATHER_COLOUR: Record<WeatherLabel, string> = {
  Clear: '#e3a81a',
  'Partly cloudy': '#9aa3b2',
  Cloudy: '#7f8a9c',
  Hazy: '#c9a877',
  Showers: '#3f7fd6',
  Rain: '#2f5fb8',
  Snow: '#8cc4ea',
  Storm: '#7a55b8',
  Fog: '#b9c0cb',
};

/** WMO weather interpretation code to the prototype's vocabulary. "Hazy" is not a WMO class and is never produced. */
export function weatherLabel(code: number): WeatherLabel {
  if (code <= 1) return 'Clear';
  if (code === 2) return 'Partly cloudy';
  if (code === 3) return 'Cloudy';
  if (code === 45 || code === 48) return 'Fog';
  if (code >= 51 && code <= 55) return 'Showers';
  if (code === 56 || code === 57 || (code >= 61 && code <= 67)) return 'Rain';
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'Snow';
  if (code >= 80 && code <= 82) return 'Showers';
  if (code >= 95) return 'Storm';
  return 'Partly cloudy';
}

export interface DayWeather {
  date: string;
  tMaxC: number;
  code: number;
  label: WeatherLabel;
  colour: string;
  source: 'forecast' | 'normal';
}

const toDayWeather = (d: WeatherDay): DayWeather => {
  const label = weatherLabel(d.code);
  return { date: d.date, tMaxC: Math.round(d.tMaxC), code: d.code, label, colour: WEATHER_COLOUR[label], source: d.source };
};

const addDays = (iso: string, n: number): string => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

const round2 = (n: number): string => (Math.round(n * 100) / 100).toFixed(2);
const TTL_SEC = 3 * 3600;
const MAX_RUN = 45;

export interface WeatherStoreOptions {
  weather: WeatherProvider;
  cache?: KeyValueCache;
}

/**
 * Per-day weather: each day uses the coordinates of its start stay. Consecutive days at the same
 * (2-decimal rounded) location are fetched as one range. Failures yield null for those days.
 */
export class WeatherStore {
  private mem = new Map<string, DayWeather[]>();
  private inflight = new Map<string, Promise<DayWeather[] | null>>();
  /** Provider calls issued (diagnostics / tests). */
  calls = 0;
  constructor(private opts: WeatherStoreOptions) {}

  async forTrip(stays: Stay[], startDate: string, days: number, signal?: AbortSignal): Promise<(DayWeather | null)[]> {
    const out: (DayWeather | null)[] = new Array<DayWeather | null>(days).fill(null);
    if (!stays.length || days < 1 || !/^\d{4}-\d{2}-\d{2}$/.test(startDate)) return out;
    const runs: { lat: number; lng: number; from: number; count: number }[] = [];
    for (let d = 0; d < days; d++) {
      const s = stayForNight(stays, d === 0 ? 0 : d - 1);
      if (!s) continue;
      const lat = Math.round(s.coords.lat * 100) / 100;
      const lng = Math.round(s.coords.lng * 100) / 100;
      const last = runs[runs.length - 1];
      if (last && last.lat === lat && last.lng === lng && last.from + last.count === d && last.count < MAX_RUN) last.count++;
      else runs.push({ lat, lng, from: d, count: 1 });
    }
    await Promise.all(
      runs.map(async (r) => {
        if (signal?.aborted) return;
        const res = await this.range(r.lat, r.lng, addDays(startDate, r.from), r.count);
        res?.forEach((w, i) => {
          out[r.from + i] = w;
        });
      }),
    );
    return out;
  }

  private range(lat: number, lng: number, start: string, count: number): Promise<DayWeather[] | null> {
    const key = `wxs:${round2(lat)},${round2(lng)}:${start}:${count}`;
    const hit = this.mem.get(key);
    if (hit) return Promise.resolve(hit);
    let p = this.inflight.get(key);
    if (!p) {
      p = this.fetch(key, lat, lng, start, count).finally(() => this.inflight.delete(key));
      this.inflight.set(key, p);
    }
    return p;
  }

  private async fetch(key: string, lat: number, lng: number, start: string, count: number): Promise<DayWeather[] | null> {
    const cache = this.opts.cache;
    if (cache) {
      try {
        const raw = await cache.get(key);
        if (raw) {
          const v = JSON.parse(raw) as DayWeather[];
          if (Array.isArray(v) && v.length === count) {
            this.mem.set(key, v);
            return v;
          }
        }
      } catch {
        /* refetch */
      }
    }
    try {
      this.calls++;
      const days = (await this.opts.weather.days(lat, lng, start, count)).map(toDayWeather);
      this.mem.set(key, days);
      if (cache) await cache.put(key, JSON.stringify(days), TTL_SEC).catch(() => undefined);
      return days;
    } catch {
      return null;
    }
  }
}
