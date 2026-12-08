import { describe, expect, it } from 'vitest';
import { clampStays, currencyForLocale, defaultSettings, defaultStartDate, defaultStay } from './defaults';
import { place, stay } from './testkit';

describe('defaults', () => {
  it('settings are derived from injected today and locale', () => {
    const s = defaultSettings(new Date('2030-01-01T10:00:00Z'), 'en-GB');
    expect(s).toMatchObject({ days: 3, leaveTime: 540, backBy: 1230, walkLimitMin: 20, pace: 'balanced', mealBreaks: true, currency: 'GBP' });
    expect(s.transportBudget).toBe(300);
    expect(new Date(`${s.startDate}T00:00:00Z`).getUTCDay()).toBe(6);
    expect(s.startDate >= '2030-01-15').toBe(true);
    expect(defaultStartDate(new Date('2030-01-01T10:00:00Z'))).toBe(s.startDate);
    expect(defaultSettings(new Date('2030-01-01T10:00:00Z'), 'ja-JP').transportBudget).toBeGreaterThan(10000);
  });
  it('currency guess with USD fallback', () => {
    expect(currencyForLocale('de-DE')).toBe('EUR');
    expect(currencyForLocale('tr')).toBe('TRY');
    expect(currencyForLocale('xx-ZZ')).toBe('USD');
    expect(currencyForLocale(undefined)).toBe('USD');
  });
  it('defaultStay: hotel by category, else next to densest cluster', () => {
    const h = place('h', 1, 1, { category: 'stay', name: 'Hotel' });
    expect(defaultStay([place('a', 5, 5), h])).toMatchObject({ name: 'Hotel', placeId: 'h', fromNight: 0, coords: { lat: 1, lng: 1 } });
    const far = place('far', 50, 50);
    const c = [place('a', 10, 10), place('b', 10.001, 10), place('c', 10, 10.001), far];
    const st = defaultStay(c)!;
    expect(st.name).toBe('Your stay');
    expect(st.coords.lat).toBeCloseTo(10.003, 5);
    expect(defaultStay([])).toBeNull();
    expect(defaultStay([place('x', 0, 0, { coords: null })])).toBeNull();
  });
  it('clampStays', () => {
    const s = [stay('c', 1, 1, 9), stay('a', 1, 1, 2), stay('b', 1, 1, 2), stay('d', 1, 1, 3)];
    const out = clampStays(s, 5);
    expect(out.map((x) => [x.id, x.fromNight])).toEqual([['a', 0], ['b', 2], ['d', 3]]);
    expect(clampStays([stay('a', 0, 0, 0), stay('b', 0, 0, 2), stay('z', 0, 0, 7)], 5).map((x) => x.id)).toEqual(['a', 'b']);
    expect(clampStays([], 3)).toEqual([]);
  });
});
