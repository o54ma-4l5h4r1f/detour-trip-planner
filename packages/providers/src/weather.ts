import type { WeatherDay } from '@detour/shared/src/api';
import { cached, coordKey, DAY, HOUR, ProviderError, resolveDeps, upstreamJson, type ProviderDeps } from './core';

export const WEATHER_MAX_DAYS = 45;
const HORIZON_DAYS = 16;
const NORMAL_YEARS = 5;
const WINDOW = 3;
const DAILY = 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max';

interface OmDaily {
  time?: string[];
  weather_code?: (number | null)[];
  temperature_2m_max?: (number | null)[];
  temperature_2m_min?: (number | null)[];
  precipitation_sum?: (number | null)[];
  precipitation_probability_max?: (number | null)[];
}

export const isValidDate = (s: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

export const addDays = (iso: string, n: number): string => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

// ---------- forecast ----------

type ForecastMap = Record<string, Omit<WeatherDay, 'date' | 'source'>>;

export function parseForecast(daily: OmDaily | undefined): ForecastMap {
  const out: ForecastMap = {};
  (daily?.time ?? []).forEach((date, i) => {
    const tMax = daily?.temperature_2m_max?.[i];
    const tMin = daily?.temperature_2m_min?.[i];
    const code = daily?.weather_code?.[i];
    if (typeof tMax !== 'number' || typeof tMin !== 'number' || typeof code !== 'number') return;
    const prob = daily?.precipitation_probability_max?.[i];
    const day: ForecastMap[string] = {
      tMaxC: tMax,
      tMinC: tMin,
      precipMm: daily?.precipitation_sum?.[i] ?? 0,
      code,
    };
    if (typeof prob === 'number') day.precipProb = prob;
    out[date] = day;
  });
  return out;
}

// ---------- climate normals ----------

/** [tMax, tMin, precipMm, wetDayFraction] keyed by "MM-DD". */
export type Normals = Record<string, [number, number, number, number]>;

const LEAP_CUM = [0, 31, 60, 91, 121, 152, 182, 213, 244, 274, 305, 335];
const doy = (mm: number, dd: number): number => (LEAP_CUM[mm - 1] ?? 0) + dd - 1;
const MD_OF: string[] = (() => {
  const out: string[] = [];
  for (let d = new Date(Date.UTC(2000, 0, 1)); d.getUTCFullYear() === 2000; d.setUTCDate(d.getUTCDate() + 1)) {
    out.push(d.toISOString().slice(5, 10));
  }
  return out;
})();

/** Mean of the same calendar date +-3 days over all supplied years. */
export function computeNormals(daily: OmDaily | undefined): Normals {
  const sums = Array.from({ length: 366 }, () => [0, 0, 0, 0, 0]); // tmax,tmin,precip,wet,count
  (daily?.time ?? []).forEach((date, i) => {
    const tMax = daily?.temperature_2m_max?.[i];
    const tMin = daily?.temperature_2m_min?.[i];
    const p = daily?.precipitation_sum?.[i];
    if (typeof tMax !== 'number' || typeof tMin !== 'number' || typeof p !== 'number') return;
    const s = sums[doy(Number(date.slice(5, 7)), Number(date.slice(8, 10)))];
    if (!s) return;
    s[0]! += tMax;
    s[1]! += tMin;
    s[2]! += p;
    s[3]! += p >= 1 ? 1 : 0;
    s[4]! += 1;
  });
  const out: Normals = {};
  for (let r = 0; r < 366; r++) {
    const acc = [0, 0, 0, 0, 0];
    for (let o = -WINDOW; o <= WINDOW; o++) {
      const s = sums[(r + o + 366) % 366];
      if (s) for (let k = 0; k < 5; k++) acc[k]! += s[k]!;
    }
    const n = acc[4]!;
    const md = MD_OF[r];
    if (n > 0 && md) out[md] = [acc[0]! / n, acc[1]! / n, acc[2]! / n, acc[3]! / n];
  }
  return out;
}

/** Representative WMO code from mean precipitation and wet-day fraction. */
export function codeFromNormal(tMax: number, precipMm: number, wetFrac: number): number {
  if (wetFrac >= 0.15 && tMax <= 1) return wetFrac >= 0.4 ? 73 : 71;
  if (wetFrac >= 0.55) return precipMm >= 5 ? 63 : 61;
  if (wetFrac >= 0.4) return 80;
  if (wetFrac >= 0.25) return 3;
  if (wetFrac >= 0.1) return 2;
  return 1;
}

const r1 = (n: number): number => Math.round(n * 10) / 10;

export interface WeatherProvider {
  /** `days` consecutive dates from `start` (YYYY-MM-DD). Forecast inside the horizon, normals beyond. */
  days(lat: number, lng: number, start: string, days: number): Promise<WeatherDay[]>;
}

/** Open-Meteo forecast + archive (keyless, CORS-enabled). Forecast cached 3 h, normals 180 d. */
export function createWeather(deps: ProviderDeps = {}): WeatherProvider {
  const { fetch, cache } = resolveDeps(deps);

  const getForecast = (lat: number, lng: number): Promise<ForecastMap> => {
    const la = coordKey(lat, 2);
    const lo = coordKey(lng, 2);
    return cached(cache, `wx:f:${la},${lo}`, 3 * HOUR, async () => {
      const r = await upstreamJson<{ daily?: OmDaily }>(
        fetch,
        'Weather service',
        `https://api.open-meteo.com/v1/forecast?latitude=${la}&longitude=${lo}&daily=${DAILY}&forecast_days=${HORIZON_DAYS}&timezone=auto`,
      );
      return parseForecast(r.daily);
    });
  };

  const getNormals = (lat: number, lng: number): Promise<Normals> => {
    const la = coordKey(lat, 2);
    const lo = coordKey(lng, 2);
    return cached(cache, `wx:n:${la},${lo}`, 180 * DAY, async () => {
      const year = new Date().getUTCFullYear();
      const r = await upstreamJson<{ daily?: OmDaily }>(
        fetch,
        'Climate service',
        `https://archive-api.open-meteo.com/v1/archive?latitude=${la}&longitude=${lo}` +
          `&start_date=${year - NORMAL_YEARS}-01-01&end_date=${year - 1}-12-31` +
          `&daily=temperature_2m_max,temperature_2m_min,precipitation_sum&timezone=auto`,
      );
      const n = computeNormals(r.daily);
      if (Object.keys(n).length === 0) throw new ProviderError(502, 'upstream_error', 'Climate service returned no data');
      return n;
    });
  };

  return {
    async days(lat, lng, start, count) {
      if (!isValidDate(start)) throw new ProviderError(400, 'bad_request', 'start must be a valid YYYY-MM-DD date');
      if (!Number.isInteger(count) || count < 1 || count > WEATHER_MAX_DAYS) {
        throw new ProviderError(400, 'bad_request', `days must be an integer in 1..${WEATHER_MAX_DAYS}`);
      }
      const dates = Array.from({ length: count }, (_, i) => addDays(start, i));
      const today = new Date().toISOString().slice(0, 10);
      const mayForecast =
        (dates[0] as string) <= addDays(today, HORIZON_DAYS + 1) && (dates[count - 1] as string) >= addDays(today, -1);
      const forecast = mayForecast ? await getForecast(lat, lng) : {};
      const normals = dates.some((d) => !forecast[d]) ? await getNormals(lat, lng) : {};
      return dates.map((date): WeatherDay => {
        const f = forecast[date];
        if (f) return { date, ...f, source: 'forecast' };
        const n = normals[date.slice(5)];
        if (!n) throw new ProviderError(502, 'upstream_error', 'Climate service returned incomplete data');
        return {
          date,
          tMaxC: r1(n[0]),
          tMinC: r1(n[1]),
          precipMm: r1(n[2]),
          precipProb: Math.round(n[3] * 100),
          code: codeFromNormal(n[0], n[2], n[3]),
          source: 'normal',
        };
      });
    },
  };
}
