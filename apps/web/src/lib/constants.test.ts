import { describe, expect, it } from 'vitest';
import { DAYC, dayInk, dayRouteColour, inkOn } from './constants';

const lum = (hex: string): number => {
  const n = parseInt(hex.slice(1), 16);
  const f = (v: number): number => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f((n >> 16) & 255) + 0.7152 * f((n >> 8) & 255) + 0.0722 * f(n & 255);
};
const ratio = (a: string, b: string): number => {
  const [x, y] = [lum(a), lum(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};

describe('day colours', () => {
  it('numbers on every day colour reach 4.5:1', () => {
    DAYC.forEach((c, d) => expect(ratio(dayInk(d), c), c).toBeGreaterThanOrEqual(4.5));
  });
  it('picks the higher-contrast text colour', () => {
    expect(inkOn('#c98a12')).not.toBe('#ffffff');
    expect(inkOn('#44506b')).toBe('#ffffff');
  });
  it('route lines on the dark map: only the two darkest colours change, and they stay visible (>= 3:1 on the dark tiles)', () => {
    const tiles = '#12161f';
    DAYC.forEach((c, d) => {
      const dark = dayRouteColour(d, true);
      expect(dayRouteColour(d, false)).toBe(c);
      if (c === '#7a5a3c' || c === '#44506b') expect(ratio(dark, tiles)).toBeGreaterThanOrEqual(4);
      else expect(dark).toBe(c);
    });
  });
});
