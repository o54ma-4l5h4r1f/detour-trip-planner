import { haversineM } from '@detour/shared';
import type { Place, Settings, Stay } from '@detour/shared';
import { APPROX_PER_USD, tariffFor } from './cost';

/** Region subtag to currency for the locales we are likely to see; USD otherwise. */
const REGION_CURRENCY: Record<string, string> = {
  US: 'USD', GB: 'GBP', CA: 'CAD', AU: 'AUD', NZ: 'NZD', CH: 'CHF', JP: 'JPY', KR: 'KRW', CN: 'CNY', HK: 'HKD',
  TW: 'TWD', SG: 'SGD', MY: 'MYR', TH: 'THB', ID: 'IDR', VN: 'VND', IN: 'INR', PH: 'PHP', TR: 'TRY', JO: 'JOD',
  QA: 'QAR', AE: 'AED', SA: 'SAR', EG: 'EGP', MA: 'MAD', TN: 'TND', IL: 'ILS', KW: 'KWD', BH: 'BHD', OM: 'OMR',
  ZA: 'ZAR', KE: 'KES', IS: 'ISK', SE: 'SEK', NO: 'NOK', DK: 'DKK', PL: 'PLN', CZ: 'CZK', HU: 'HUF', RO: 'RON',
  BG: 'BGN', RS: 'RSD', UA: 'UAH', MX: 'MXN', BR: 'BRL', AR: 'ARS', CL: 'CLP', CO: 'COP', PE: 'PEN',
  // Euro area
  DE: 'EUR', FR: 'EUR', IT: 'EUR', ES: 'EUR', PT: 'EUR', NL: 'EUR', BE: 'EUR', AT: 'EUR', IE: 'EUR', FI: 'EUR',
  GR: 'EUR', LU: 'EUR', SK: 'EUR', SI: 'EUR', EE: 'EUR', LV: 'EUR', LT: 'EUR', HR: 'EUR', CY: 'EUR', MT: 'EUR',
};

/** Guess a currency from a BCP-47 locale such as "en-GB" or "de-DE"; USD when unknown. */
export function currencyForLocale(locale: string | undefined): string {
  if (!locale) return 'USD';
  let region: string | undefined;
  try {
    const l = new Intl.Locale(locale);
    region = (l.region ?? l.maximize().region)?.toUpperCase();
  } catch {
    region = /[-_]([A-Za-z]{2})\b/.exec(locale)?.[1]?.toUpperCase();
  }
  return (region && REGION_CURRENCY[region]) || 'USD';
}

const iso = (d: Date): string => d.toISOString().slice(0, 10);

/** First Saturday on or after today + 14 days: a plausible "next trip" start. */
export function defaultStartDate(today: Date): string {
  const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + 14));
  d.setUTCDate(d.getUTCDate() + ((6 - d.getUTCDay() + 7) % 7));
  return iso(d);
}

/** Budget of "300 USD" scaled to the currency's magnitude and rounded to 2 significant digits. */
function defaultBudget(currency: string): number {
  const per = APPROX_PER_USD[currency] ?? 1;
  const raw = 300 * Math.max(per, 1);
  if (raw <= 300) return 300;
  const mag = 10 ** (Math.floor(Math.log10(raw)) - 1);
  return Math.round(raw / mag) * mag;
}

/** `today` and `locale` are injected so this stays pure. */
export function defaultSettings(today: Date, locale?: string): Settings {
  const currency = currencyForLocale(locale);
  const t = tariffFor(undefined, currency);
  return {
    days: 3,
    startDate: defaultStartDate(today),
    leaveTime: 9 * 60,
    backBy: 20 * 60 + 30,
    walkLimitMin: 20,
    pace: 'balanced',
    mealBreaks: true,
    transportBudget: defaultBudget(currency),
    currency,
    taxi: { base: t.base, perKm: t.perKm, perMin: t.perMin, minimum: t.minimum },
  };
}

/**
 * Port of the prototype's rule: the first saved place categorised as a stay, otherwise a point
 * just next to the densest cluster (most places within 4 km), named "Your stay".
 */
export function defaultStay(places: Place[], id = 'stay-1'): Stay | null {
  const withCoords = places.filter((p): p is Place & { coords: NonNullable<Place['coords']> } => p.coords !== null);
  if (!withCoords.length) return null;
  const hotel = withCoords.find((p) => p.category === 'stay');
  if (hotel) return { id, name: hotel.name, coords: hotel.coords, fromNight: 0, placeId: hotel.id };
  let best = withCoords[0]!;
  let bestN = -1;
  for (const p of withCoords) {
    let n = 0;
    for (const q of withCoords) if (haversineM(p.coords, q.coords) < 4000) n++;
    if (n > bestN) {
      bestN = n;
      best = p;
    }
  }
  return {
    id,
    name: 'Your stay',
    coords: { lat: best.coords.lat + 0.003, lng: best.coords.lng + 0.003 },
    fromNight: 0,
  };
}

/**
 * Keep stays meaningful for a trip of `days` days: sorted, the first at night 0, one per night,
 * and none starting after night days-2 (the last day returns to where it started, so a later
 * stay would never be used). Always keeps at least the first stay.
 */
export function clampStays(stays: Stay[], days: number): Stay[] {
  if (!stays.length) return [];
  const lastNight = Math.max(0, days - 2);
  const sorted = stays.map((s, i) => ({ s, i })).sort((a, b) => a.s.fromNight - b.s.fromNight || a.i - b.i);
  const byNight = new Map<number, Stay>();
  sorted.forEach(({ s }, k) => {
    const night = k === 0 ? 0 : Math.max(0, Math.round(s.fromNight));
    if (k > 0 && night > lastNight) return;
    byNight.set(night, { ...s, fromNight: night });
  });
  return [...byNight.values()].sort((a, b) => a.fromNight - b.fromNight);
}
