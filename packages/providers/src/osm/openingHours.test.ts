import { describe, expect, it } from 'vitest';
import type { WeeklyHours } from '@detour/shared';
import { parseOpeningHours } from './openingHours';

const NAMES = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'] as const;
const fmt = (m: number): string => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
/** Render as "Su=..|Mo=09:00-17:00|..." with only non-empty days listed. */
function render(h: WeeklyHours | null): string | null {
  if (!h) return null;
  return NAMES.map((n, i) => `${n}=${(h[i] ?? []).map((x) => `${fmt(x.open)}-${fmt(x.close)}`).join(',')}`)
    .filter((s) => !s.endsWith('='))
    .join(' ');
}
const days = (list: string, spans: string): string =>
  list
    .split(' ')
    .map((d) => `${d}=${spans}`)
    .join(' ');
const ORDER = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
const sortDays = (s: string): string =>
  s
    .split(' ')
    .sort((a, b) => ORDER.indexOf(a.slice(0, 2)) - ORDER.indexOf(b.slice(0, 2)))
    .join(' ');
const ALL = 'Su Mo Tu We Th Fr Sa';
const exp = (...parts: string[]): string => sortDays(parts.join(' '));

const CASES: [string, string, string | null][] = [
  ['24/7', '24/7', exp(days(ALL, '00:00-24:00'))],
  ['24/7 with comment', '24/7 "always open"', exp(days(ALL, '00:00-24:00'))],
  ['weekday office', 'Mo-Fr 09:00-17:00', exp(days('Mo Tu We Th Fr', '09:00-17:00'))],
  ['weekday + saturday', 'Mo-Fr 09:00-17:00; Sa 10:00-14:00', exp(days('Mo Tu We Th Fr', '09:00-17:00'), 'Sa=10:00-14:00')],
  ['lower case no spaces', 'mo-fr 09:00-17:00', exp(days('Mo Tu We Th Fr', '09:00-17:00'))],
  ['messy spacing', '  Mo - Fr   09:00 - 17:00 ;  Sa   10:00-14:00 ', exp(days('Mo Tu We Th Fr', '09:00-17:00'), 'Sa=10:00-14:00')],
  ['upper case', 'MO-FR 09:00-17:00', exp(days('Mo Tu We Th Fr', '09:00-17:00'))],
  ['trailing semicolon', 'Mo-Fr 09:00-17:00;', exp(days('Mo Tu We Th Fr', '09:00-17:00'))],
  ['en dash and spaces', 'Mo–Fr 09:00–17:00', exp(days('Mo Tu We Th Fr', '09:00-17:00'))],
  ['day list + two ranges', 'Mo,We-Fr 10:00-12:00,14:00-18:00', exp(days('Mo We Th Fr', '10:00-12:00,14:00-18:00'))],
  ['two ranges spaced', 'Mo-Fr 10:00-12:00, 14:00-18:00', exp(days('Mo Tu We Th Fr', '10:00-12:00,14:00-18:00'))],
  ['bare range = every day', '08:00-20:00', exp(days(ALL, '08:00-20:00'))],
  ['bare range 24:00', '00:00-24:00', exp(days(ALL, '00:00-24:00'))],
  ['everyday Mo-Su', 'Mo-Su 11:00-23:00', exp(days(ALL, '11:00-23:00'))],
  ['later rule overrides', 'Mo-Su 09:00-18:00; Su 10:00-16:00', exp(days('Mo Tu We Th Fr Sa', '09:00-18:00'), 'Su=10:00-16:00')],
  ['off overrides', 'Mo-Su 09:00-18:00; Su off', exp(days('Mo Tu We Th Fr Sa', '09:00-18:00'))],
  ['closed keyword', 'Mo-Sa 09:00-18:00; Su closed', exp(days('Mo Tu We Th Fr Sa', '09:00-18:00'))],
  ['PH off ignored', 'Mo-Fr 09:00-17:00; PH off', exp(days('Mo Tu We Th Fr', '09:00-17:00'))],
  ['SH off ignored', 'Mo-Fr 09:00-17:00; SH off; PH off', exp(days('Mo Tu We Th Fr', '09:00-17:00'))],
  ['Su,PH off', 'Mo-Sa 09:00-17:00; Su,PH off', exp(days('Mo Tu We Th Fr Sa', '09:00-17:00'))],
  ['PH inside day list', 'Mo-Fr,PH 10:00-16:00', exp(days('Mo Tu We Th Fr', '10:00-16:00'))],
  ['PH comma rule', 'Mo-Fr 09:00-17:00, PH off', exp(days('Mo Tu We Th Fr', '09:00-17:00'))],
  ['wrap Fr-Mo', 'Fr-Mo 12:00-22:00', exp(days('Fr Sa Su Mo', '12:00-22:00'))],
  ['wrap Sa-Tu', 'Sa-Tu 10:00-14:00', exp(days('Sa Su Mo Tu', '10:00-14:00'))],
  ['past midnight', 'Fr,Sa 18:00-02:00', exp(days('Fr Sa', '18:00-26:00'))],
  ['past midnight every day', 'Mo-Su 20:00-04:00', exp(days(ALL, '20:00-28:00'))],
  ['past midnight 03:30', 'Mo-Su 11:00-03:30', exp(days(ALL, '11:00-27:30'))],
  ['explicit >24 end', 'Fr 18:00-26:00', exp('Fr=18:00-26:00')],
  ['open end', 'Mo-Fr 10:00+', exp(days('Mo Tu We Th Fr', '10:00-24:00'))],
  ['sunrise-sunset', 'Mo-Su sunrise-sunset', exp(days(ALL, '06:00-18:00'))],
  ['dawn-dusk', 'Mo-Su dawn-dusk', exp(days(ALL, '05:30-18:30'))],
  ['sunrise to 20:00', 'Mo-Su sunrise-20:00', exp(days(ALL, '06:00-20:00'))],
  ['hours without minutes', 'Mo-Fr 9-17', exp(days('Mo Tu We Th Fr', '09:00-17:00'))],
  ['single digit hour', 'Mo-Fr 9:30-17:00', exp(days('Mo Tu We Th Fr', '09:30-17:00'))],
  ['dot separator', 'Mo-Fr 08.30-17.00', exp(days('Mo Tu We Th Fr', '08:30-17:00'))],
  ['am/pm', 'Mo-Fr 9am-5pm', exp(days('Mo Tu We Th Fr', '09:00-17:00'))],
  ['full day names', 'Monday-Friday 09:00-17:00', exp(days('Mo Tu We Th Fr', '09:00-17:00'))],
  ['3-letter names', 'Mon-Fri 09:00-17:00; Sat 10:00-13:00', exp(days('Mo Tu We Th Fr', '09:00-17:00'), 'Sa=10:00-13:00')],
  ['additive comma rule', 'Mo 10:00-12:00, Tu 14:00-16:00', exp('Mo=10:00-12:00', 'Tu=14:00-16:00')],
  ['restaurant split shifts', 'Tu-Su 12:00-15:00,18:00-23:00; Mo off', exp(days('Tu We Th Fr Sa Su', '12:00-15:00,18:00-23:00'))],
  ['overlapping ranges merge', 'Mo 09:00-13:00,12:00-17:00', exp('Mo=09:00-17:00')],
  ['trailing open', 'Mo-Fr 10:00-12:00 open', exp(days('Mo Tu We Th Fr', '10:00-12:00'))],
  ['comment after rule', 'Mo-Fr 09:00-17:00 "by phone"', exp(days('Mo Tu We Th Fr', '09:00-17:00'))],
  ['single date exception ignored', 'Mo-Fr 09:00-17:00; Dec 25 off', exp(days('Mo Tu We Th Fr', '09:00-17:00'))],
  ['two dates exception ignored', 'Mo-Sa 10:00-18:00; Dec 25,Jan 1 off', exp(days('Mo Tu We Th Fr Sa', '10:00-18:00'))],
  ['short date range exception', 'Mo-Su 10:00-18:00; Dec 24-26 off', exp(days(ALL, '10:00-18:00'))],
  ['easter exception', 'Mo-Su 10:00-18:00; Easter off', exp(days(ALL, '10:00-18:00'))],
  ['nth weekday exception', 'Mo-Fr 09:00-17:00; Sa[1] 10:00-12:00', exp(days('Mo Tu We Th Fr', '09:00-17:00'))],
  ['month range -> null', 'Apr-Oct: Mo-Su 09:00-19:00', null],
  ['month range with winter -> null', 'Apr-Oct Mo-Su 09:00-19:00; Nov-Mar Mo-Fr 10:00-16:00', null],
  ['month in later rule -> null', 'Mo-Fr 09:00-17:00; Jul-Aug off', null],
  ['week numbers -> null', 'week 1-26 Mo-Fr 09:00-17:00', null],
  ['year -> null', '2026 Mo-Fr 09:00-17:00', null],
  ['date range across months -> null', 'Mo-Su 10:00-18:00; Dec 24-Jan 2 off', null],
  ['sunset offset -> null', 'Mo-Su sunrise-(sunset+01:00)', null],
  ['unknown -> null', 'Mo-Fr unknown', null],
  ['only off -> null', 'off', null],
  ['only PH rule -> null', 'PH 10:00-12:00', null],
  ['fallback || -> null', 'Mo-Fr 09:00-17:00 || "see website"', null],
  ['words only -> null', 'by appointment', null],
  ['days without times -> null', 'Mo-Fr', null],
  ['garbage -> null', '???', null],
  ['empty -> null', '', null],
  ['whitespace -> null', '   ', null],
  ['bad hour -> null', 'Mo-Fr 25:99-17:00', null],
  ['bad day -> null', 'Xx-Fr 09:00-17:00', null],
  ['single time -> null', 'Mo-Fr 09:00', null],
  ['long junk -> null', 'x'.repeat(2000), null],
  ['sql-ish -> null', "'; DROP TABLE hours;--", null],
  ['sunday 7-day mix', 'Su 10:00-14:00; Mo-Sa 08:00-20:00', exp('Su=10:00-14:00', days('Mo Tu We Th Fr Sa', '08:00-20:00'))],
];

describe('parseOpeningHours', () => {
  it('has at least 40 cases', () => expect(CASES.length).toBeGreaterThanOrEqual(40));
  it.each(CASES)('%s', (_n, input, expected) => {
    expect(render(parseOpeningHours(input))).toBe(expected);
  });

  it('never throws on non-strings and odd input', () => {
    for (const v of [undefined, null, 5, {}, [], '\u0000', '\n', ';;;', ',,,', '24/7;;', 'Mo-', '-Fr', '--', 'Mo-Fr 09:00-', '+', '10:00+-']) {
      expect(() => parseOpeningHours(v as unknown as string)).not.toThrow();
    }
  });

  it('index 0 is Sunday and result is a 7-tuple of fresh arrays', () => {
    const h = parseOpeningHours('Su 10:00-12:00');
    expect(h?.[0]).toEqual([{ open: 600, close: 720 }]);
    expect(h?.[1]).toEqual([]);
    expect(h).toHaveLength(7);
  });
});
