import { fmtClock } from '@detour/shared';
import { describe, expect, it } from 'vitest';
import { fitWindow } from './format';

describe('fitWindow', () => {
  it('a back-by at or before the leave time is the next day', () => {
    expect(fitWindow(540, 30)).toEqual({ backBy: 1470, note: 'next-day' });
    expect(fitWindow(540, 540)).toEqual({ backBy: 1980, note: 'next-day' });
    expect(fitWindow(540, 1230)).toEqual({ backBy: 1230, note: null });
  });
  it('re-reads the clock time when the leave time moves (also back to same day)', () => {
    expect(fitWindow(60, 1470)).toEqual({ backBy: 1470, note: 'next-day' });
    expect(fitWindow(1300, 1230)).toEqual({ backBy: 2670, note: 'next-day' });
    expect(fitWindow(540, 1470).backBy).toBe(1470);
    expect(fitWindow(30, 1470)).toEqual({ backBy: 1470, note: 'next-day' });
    expect(fitWindow(30, 20 * 60 + 30)).toEqual({ backBy: 1230, note: null });
  });
  it('is at least one hour and at most 24 h', () => {
    expect(fitWindow(540, 570)).toEqual({ backBy: 600, note: 'min' });
    const w = fitWindow(540, 539);
    expect(w.backBy - 540).toBeLessThanOrEqual(1440);
  });
});

describe('fmtClock', () => {
  it('marks times past midnight', () => {
    expect(fmtClock(1230)).toBe('20:30');
    expect(fmtClock(1470)).toBe('00:30 +1');
    expect(fmtClock(2910)).toBe('00:30 +2');
  });
});
