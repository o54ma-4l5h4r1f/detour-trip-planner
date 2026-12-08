import { describe, expect, it } from 'vitest';
import { formatMoney, plannerTariff, stayCountry, tariffFor, tariffSourceFor, tariffsByDay, TAXI_TARIFFS } from './cost';
import { place, stay } from './testkit';

describe('tariffs', () => {
  it('has the required countries and 60+ rows', () => {
    expect(Object.keys(TAXI_TARIFFS).length).toBeGreaterThanOrEqual(60);
    for (const cc of 'TR MY JO QA TN IS ZA TH AE SA EG MA GB FR DE IT ES PT GR NL US CA MX JP KR SG ID VN IN AU NZ'.split(' ')) {
      expect(TAXI_TARIFFS[cc], cc).toBeDefined();
    }
  });

  it('reports the tariff source', () => {
    expect(tariffSourceFor('tr')).toBe('table');
    expect(tariffSourceFor('FJ')).toBe('regional-default');
    expect(tariffSourceFor('ZZ')).toBe('global-default');
    expect(tariffSourceFor(undefined)).toBe('global-default');
    expect(tariffFor('FJ', 'USD').tariffSource).toBe('regional-default');
  });

  it('converts local currency into the user currency with fx rates (units per 1 user currency)', () => {
    // 1 EUR = 40 TRY  =>  55 TRY base = 1.375 EUR
    const t = tariffFor('TR', 'EUR', { TRY: 40 });
    expect(t.rateSource).toBe('fx');
    expect(t.base).toBeCloseTo(1.38, 2);
    expect(t.perKm).toBeCloseTo(0.5, 2);
    expect(t.localCurrency).toBe('TRY');
    expect(t.minimum).toBeCloseTo(2.5, 2);
  });

  it('same currency is untouched; no rates falls back to static approximations', () => {
    const us = tariffFor('US', 'USD', {});
    expect(us.rateSource).toBe('same');
    expect(us.base).toBe(3);
    const jp = tariffFor('JP', 'USD');
    expect(jp.rateSource).toBe('static');
    expect(jp.base).toBeGreaterThan(2);
    expect(jp.base).toBeLessThan(6);
  });

  it('formats money sensibly', () => {
    expect(formatMoney(1234.5, 'USD', 'en-US')).toBe('$1,235');
    expect(formatMoney(3.5, 'USD', 'en-US')).toBe('$3.50');
    expect(formatMoney(4200, 'JPY', 'en-US')).toContain('4,200');
  });

  it.each([
    [0, 'USD', '$0.00'],
    [7.43, 'USD', '$7.43'],
    [3.5, 'USD', '$3.50'],
    [9.994, 'USD', '$9.99'],
    [9.996, 'USD', '$10'],
    [10, 'USD', '$10'],
    [29.6, 'USD', '$30'],
    [1234.5, 'USD', '$1,235'],
    [8.84, 'EUR', '€8.84'],
    [4.5, 'JPY', '¥5'],
    [4200.4, 'JPY', '¥4,200'],
    [12345, 'KRW', '₩12,345'],
    [0.4, 'KRW', '₩0'],
  ])('money table: %s %s -> %s', (amount, cur, want) => {
    expect(formatMoney(amount, cur, 'en-US')).toBe(want);
  });

  it('tariffsByDay follows each day start stay; plannerTariff uses the first stay', () => {
    const places = [place('a', 41, 29, { countryCode: 'TR' }), place('b', 51.5, -0.1, { countryCode: 'GB' })];
    const stays = [stay('s1', 41.01, 29.01, 0), stay('s2', 51.5, -0.12, 1)];
    const by = tariffsByDay(stays, 4, places, 'USD', {});
    expect(by.map((x) => x.localCurrency)).toEqual(['TRY', 'TRY', 'GBP', 'GBP']);
    expect(plannerTariff(stays, places, 'USD', {}).localCurrency).toBe('TRY');
    expect(stayCountry(stays[1]!, places)).toBe('GB');
    expect(stayCountry({ ...stays[0]!, coords: { lat: -30, lng: -60 } }, places)).toBeUndefined();
  });
});
