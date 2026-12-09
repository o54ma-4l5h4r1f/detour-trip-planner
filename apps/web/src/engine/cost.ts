/**
 * Approximate taxi / ride-hail tariffs per country, in LOCAL currency.
 *
 * IMPORTANT: these numbers are rough public-knowledge estimates (typical metered city fares,
 * roughly 2024-2025 levels), NOT live prices and not an official source. Ride-hailing surge,
 * night/airport surcharges and tolls are ignored. They exist only to give the planner a sane
 * order of magnitude for "walk or ride" decisions and the trip cost total. Countries without a
 * row fall back to a regional default (priced in USD / EUR), then to a global default.
 */
import { haversineM, stayForNight } from '@detour/shared';
import type { Place, Stay, TaxiTariff } from '@detour/shared';

export interface LocalTariff {
  /** ISO 4217 currency the amounts below are in. */
  currency: string;
  base: number;
  perKm: number;
  perMin: number;
  minimum: number;
}

export type TariffSource = 'table' | 'regional-default' | 'global-default';

const t = (currency: string, base: number, perKm: number, perMin: number, minimum: number): LocalTariff => ({
  currency,
  base,
  perKm,
  perMin,
  minimum,
});

export const TAXI_TARIFFS: Record<string, LocalTariff> = {
  // Middle East & North Africa
  TR: t('TRY', 55, 20, 1.5, 100),
  JO: t('JOD', 0.35, 0.25, 0.02, 0.6),
  QA: t('QAR', 4, 1.8, 0.2, 12),
  TN: t('TND', 0.7, 0.9, 0.05, 2),
  AE: t('AED', 5, 2, 0.3, 12),
  SA: t('SAR', 6, 2, 0.3, 12),
  EG: t('EGP', 15, 7, 0.5, 25),
  MA: t('MAD', 7, 3.5, 0.2, 10),
  IL: t('ILS', 12, 4.5, 1, 20),
  KW: t('KWD', 0.6, 0.2, 0.01, 1),
  BH: t('BHD', 0.8, 0.2, 0.02, 1),
  OM: t('OMR', 1, 0.3, 0.01, 1.5),
  // Sub-Saharan Africa
  ZA: t('ZAR', 20, 15, 2, 40),
  KE: t('KES', 100, 70, 3, 200),
  TZ: t('TZS', 3000, 1800, 50, 5000),
  // Europe
  GB: t('GBP', 3.5, 2.2, 0.35, 6),
  FR: t('EUR', 4, 1.6, 0.6, 8),
  DE: t('EUR', 4.3, 2.2, 0.5, 8),
  IT: t('EUR', 3.5, 1.3, 0.4, 9),
  ES: t('EUR', 2.5, 1.2, 0.35, 5),
  PT: t('EUR', 3.5, 0.85, 0.15, 5),
  GR: t('EUR', 1.3, 0.75, 0.2, 4),
  NL: t('EUR', 3.3, 2, 0.4, 8),
  AT: t('EUR', 4, 1.5, 0.4, 9),
  BE: t('EUR', 3.5, 2, 0.5, 9),
  IE: t('EUR', 4, 1.4, 0.4, 8),
  FI: t('EUR', 6, 1.6, 0.8, 10),
  LU: t('EUR', 3.5, 2, 0.3, 8),
  CY: t('EUR', 4, 0.9, 0.15, 5),
  MT: t('EUR', 3, 0.9, 0.15, 5),
  SK: t('EUR', 2, 0.9, 0.2, 4),
  SI: t('EUR', 2.5, 1.2, 0.2, 5),
  EE: t('EUR', 2, 0.9, 0.15, 4),
  LV: t('EUR', 2, 0.8, 0.1, 4),
  LT: t('EUR', 1.5, 0.7, 0.1, 3),
  HR: t('EUR', 2.5, 1.2, 0.2, 5),
  IS: t('ISK', 800, 380, 20, 1500),
  CH: t('CHF', 6, 3.5, 1, 10),
  SE: t('SEK', 50, 18, 5, 100),
  NO: t('NOK', 60, 20, 8, 120),
  DK: t('DKK', 40, 14, 6, 80),
  PL: t('PLN', 7, 2.8, 0.5, 12),
  CZ: t('CZK', 60, 28, 4, 100),
  HU: t('HUF', 700, 420, 60, 1000),
  RO: t('RON', 3.5, 2, 0.2, 7),
  BG: t('BGN', 1.2, 1, 0.1, 3),
  RS: t('RSD', 250, 90, 5, 300),
  AL: t('ALL', 300, 100, 5, 400),
  UA: t('UAH', 60, 15, 1, 100),
  GE: t('GEL', 3, 1.2, 0.1, 4),
  AM: t('AMD', 600, 220, 10, 800),
  AZ: t('AZN', 2, 0.7, 0.05, 3),
  // Americas
  US: t('USD', 3, 2.2, 0.4, 8),
  CA: t('CAD', 3.5, 1.8, 0.6, 8),
  MX: t('MXN', 30, 8, 1.5, 50),
  BR: t('BRL', 6, 3.5, 0.5, 12),
  AR: t('ARS', 1000, 800, 30, 2000),
  CL: t('CLP', 1200, 600, 80, 2000),
  CO: t('COP', 5000, 1800, 100, 8000),
  PE: t('PEN', 5, 2, 0.2, 8),
  // Asia
  JP: t('JPY', 500, 400, 80, 500),
  KR: t('KRW', 4800, 1000, 130, 4800),
  SG: t('SGD', 4, 0.7, 0.3, 6),
  MY: t('MYR', 3, 1.4, 0.3, 6),
  TH: t('THB', 35, 8, 2, 50),
  ID: t('IDR', 10000, 6500, 500, 20000),
  VN: t('VND', 12000, 14000, 500, 25000),
  IN: t('INR', 50, 14, 1, 70),
  CN: t('CNY', 12, 2.5, 0.5, 12),
  HK: t('HKD', 27, 9, 0.5, 27),
  TW: t('TWD', 85, 25, 3, 100),
  PH: t('PHP', 45, 13, 2, 70),
  LK: t('LKR', 100, 90, 3, 200),
  NP: t('NPR', 100, 55, 2, 150),
  KZ: t('KZT', 700, 150, 20, 900),
  UZ: t('UZS', 8000, 3000, 100, 10000),
  // Oceania
  AU: t('AUD', 4.5, 2.2, 0.7, 12),
  NZ: t('NZD', 3.5, 2.5, 0.9, 10),
};

export type Region = 'europe' | 'north-america' | 'latin-america' | 'middle-east' | 'africa' | 'asia' | 'oceania';

export const REGIONAL_TARIFFS: Record<Region, LocalTariff> = {
  europe: t('EUR', 3, 1.4, 0.3, 6),
  'north-america': t('USD', 3, 2, 0.4, 8),
  'latin-america': t('USD', 1.5, 0.8, 0.1, 3),
  'middle-east': t('USD', 1.8, 0.7, 0.1, 3),
  africa: t('USD', 1.5, 0.7, 0.08, 3),
  asia: t('USD', 1.3, 0.6, 0.08, 2.5),
  oceania: t('USD', 4, 2, 0.6, 10),
};

export const GLOBAL_TARIFF: LocalTariff = t('USD', 2.5, 1, 0.15, 4);

const REGION_CODES: Record<Region, string> = {
  europe: 'AD BY BA MD ME MK XK LI MC SM VA RU GI FO',
  'north-america': 'PR BM GL',
  'latin-america': 'BO PY UY EC VE CR PA GT DO CU HN SV NI JM TT BS BB BZ GY SR',
  'middle-east': 'IQ IR LB SY YE PS LY DZ',
  africa: 'SN CI CM UG RW ZM ZW NA BW MZ MG MU NG GH ET SD AO CD CG GA ML BF NE TD SO DJ ER MW LS SZ SL LR GM CV',
  asia: 'PK BD MM KH LA MN BT MV TJ KG TM BN AF TL MO',
  oceania: 'FJ PG NC PF WS TO VU SB',
};
const REGION_OF = new Map<string, Region>();
for (const [r, codes] of Object.entries(REGION_CODES)) for (const c of codes.split(' ')) REGION_OF.set(c, r as Region);

export function tariffSourceFor(countryCode: string | undefined): TariffSource {
  const cc = countryCode?.toUpperCase();
  if (cc && TAXI_TARIFFS[cc]) return 'table';
  if (cc && REGION_OF.has(cc)) return 'regional-default';
  return 'global-default';
}

/** Approximate units of currency per 1 USD; offline fallback when no live rate is supplied. */
export const APPROX_PER_USD: Record<string, number> = {
  USD: 1, EUR: 0.92, GBP: 0.79, CHF: 0.88, CAD: 1.37, AUD: 1.52, NZD: 1.65, JPY: 150, KRW: 1350, CNY: 7.2,
  HKD: 7.8, TWD: 32, SGD: 1.34, MYR: 4.5, THB: 35, IDR: 16000, VND: 25000, INR: 84, PHP: 57, LKR: 300,
  NPR: 135, KZT: 480, UZS: 12700, TRY: 40, JOD: 0.71, QAR: 3.64, TND: 3.1, AED: 3.67, SAR: 3.75, EGP: 50,
  MAD: 10, ILS: 3.7, KWD: 0.31, BHD: 0.38, OMR: 0.385, ZAR: 18, KES: 130, TZS: 2600, ISK: 138, SEK: 10.5,
  NOK: 10.8, DKK: 6.9, PLN: 4, CZK: 23, HUF: 365, RON: 4.6, BGN: 1.8, RSD: 108, ALL: 93, UAH: 41, GEL: 2.7,
  AMD: 390, AZN: 1.7, MXN: 18, BRL: 5.5, ARS: 1000, CLP: 950, COP: 4100, PEN: 3.75,
};

export type RateSource = 'same' | 'fx' | 'static' | 'unconverted';

/**
 * Convert between currencies. `rates` are units of X per 1 `base` as returned by createFx(base).rates;
 * `base` is the currency those rates are quoted against (we use the user's currency).
 */
export function convertAmount(
  amount: number,
  from: string,
  to: string,
  rates: Record<string, number> | undefined,
  base: string = to,
): { value: number; via: RateSource } {
  if (from === to) return { value: amount, via: 'same' };
  const per = (c: string): number | undefined => (c === base ? 1 : rates?.[c]);
  const rf = per(from);
  const rt = per(to);
  if (rf && rt && rf > 0 && rt > 0) return { value: (amount / rf) * rt, via: 'fx' };
  const sf = APPROX_PER_USD[from];
  const st = APPROX_PER_USD[to];
  if (sf && st) return { value: (amount / sf) * st, via: 'static' };
  return { value: amount, via: 'unconverted' };
}

export interface ConvertedTariff extends TaxiTariff {
  tariffSource: TariffSource;
  /** Currency the table row was written in. */
  localCurrency: string;
  rateSource: RateSource;
}

const rnd = (n: number, d: number): number => {
  const f = 10 ** d;
  return Math.round(n * f) / f;
};

/**
 * Tariff for `countryCode` expressed in `userCurrency`.
 * @param fxRates units of X per 1 `userCurrency` (createFx(userCurrency).rates); may be empty/undefined.
 */
export function tariffFor(
  countryCode: string | undefined,
  userCurrency: string,
  fxRates?: Record<string, number>,
): ConvertedTariff {
  const cc = countryCode?.toUpperCase();
  const source = tariffSourceFor(cc);
  const row =
    source === 'table' ? TAXI_TARIFFS[cc!]! : source === 'regional-default' ? REGIONAL_TARIFFS[REGION_OF.get(cc!)!] : GLOBAL_TARIFF;
  const cv = (n: number, d: number): number => rnd(convertAmount(n, row.currency, userCurrency, fxRates).value, d);
  const via = convertAmount(1, row.currency, userCurrency, fxRates).via;
  return {
    base: cv(row.base, 2),
    perKm: cv(row.perKm, 2),
    perMin: cv(row.perMin, 3),
    minimum: cv(row.minimum, 2),
    tariffSource: source,
    localCurrency: row.currency,
    rateSource: via,
  };
}

/** Country of a stay: its saved place's country, else the nearest place with a country within 150 km. */
export function stayCountry(stay: Stay, places: Place[]): string | undefined {
  if (stay.placeId) {
    const p = places.find((x) => x.id === stay.placeId);
    if (p?.countryCode) return p.countryCode;
  }
  let best: string | undefined;
  let bd = 150_000;
  for (const p of places) {
    if (!p.coords || !p.countryCode) continue;
    const d = haversineM(stay.coords, p.coords);
    if (d < bd) {
      bd = d;
      best = p.countryCode;
    }
  }
  return best;
}

/** Tariff of each day's START stay (day 0 starts at night 0, day d at night d-1). */
export function tariffsByDay(
  stays: Stay[],
  days: number,
  places: Place[],
  userCurrency: string,
  fxRates?: Record<string, number>,
): ConvertedTariff[] {
  const out: ConvertedTariff[] = [];
  for (let d = 0; d < days; d++) {
    const s = stayForNight(stays, d === 0 ? 0 : d - 1);
    out.push(tariffFor(s ? stayCountry(s, places) : undefined, userCurrency, fxRates));
  }
  return out;
}

const sameRate = (a: TaxiTariff, b: TaxiTariff): boolean => a.base === b.base && a.perKm === b.perKm && a.perMin === b.perMin && a.minimum === b.minimum;

/**
 * Per-day tariffs for the planner (`taxiByDay`), in the user's currency; undefined when every day uses the same
 * tariff (the planner then needs nothing beyond `Settings.taxi`).
 */
export function taxiByDayFor(
  stays: Stay[],
  days: number,
  places: Place[],
  userCurrency: string,
  fxRates?: Record<string, number>,
): TaxiTariff[] | undefined {
  if (stays.length < 2) return undefined;
  const all = tariffsByDay(stays, days, places, userCurrency, fxRates).map((t) => ({ base: t.base, perKm: t.perKm, perMin: t.perMin, minimum: t.minimum }));
  return all.every((t) => sameRate(t, all[0]!)) ? undefined : all;
}

/** Country codes whose local rates are in play on different days (more than one only when the tariffs differ). */
export function taxiCountries(stays: Stay[], days: number, places: Place[]): string[] {
  if (stays.length < 2) return [];
  const seen: string[] = [];
  const rates: TaxiTariff[] = [];
  for (let d = 0; d < days; d++) {
    const s = stayForNight(stays, d === 0 ? 0 : d - 1);
    const cc = s ? stayCountry(s, places)?.toUpperCase() : undefined;
    if (!cc || seen.includes(cc)) continue;
    seen.push(cc);
    const t = tariffFor(cc, 'USD');
    rates.push(t);
  }
  return rates.some((t) => !sameRate(t, rates[0]!)) ? seen : [];
}

/**
 * The single tariff for Settings.taxi: the first stay's country. Settings.taxi is one tariff for
 * the whole trip, so multi-country trips are priced with this one everywhere (see tariffsByDay).
 */
export function plannerTariff(
  stays: Stay[],
  places: Place[],
  userCurrency: string,
  fxRates?: Record<string, number>,
): ConvertedTariff {
  const first = stayForNight(stays, 0);
  return tariffFor(first ? stayCountry(first, places) : undefined, userCurrency, fxRates);
}

/**
 * The one money rule for every displayed amount (totals, per-day costs, legs, budget):
 * - currencies without minor units (JPY, KRW...) never show decimals;
 * - otherwise whole units from 10 up, and at most 2 decimals below 10 ("$7.43", "$3.50").
 * `locale` defaults to the browser's, so every screen formats alike.
 */
export function formatMoney(amount: number, currency: string, locale?: string): string {
  const loc = locale ?? (typeof navigator === 'undefined' ? undefined : navigator.language);
  try {
    const minor = new Intl.NumberFormat(loc, { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
    const cents = Math.round(Math.abs(amount) * 100) / 100;
    const digits = minor === 0 || cents >= 10 ? 0 : 2;
    return new Intl.NumberFormat(loc, {
      style: 'currency',
      currency,
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(amount);
  } catch {
    return `${Math.round(amount)} ${currency}`;
  }
}
