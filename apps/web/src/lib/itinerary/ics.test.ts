import { describe, expect, it } from 'vitest';
import { buildIcs, escapeText, floating, foldLine, icsFileName, dateOnly } from './ics';
import type { Itinerary, ItStop } from './model';

const stop = (over: Partial<ItStop> = {}): ItStop => ({
  kind: 'stop', placeId: 'p1', name: 'Test Cafe', typeLabel: 'Café', address: '1 Test St, Testville', coords: { lat: 41.01, lng: 28.97 },
  mapsUrl: 'https://www.google.com/maps?cid=7', arrive: 9 * 60 + 15, depart: 10 * 60, arriveText: '09:15', dwellMin: 45, dwellText: '45 min',
  warnings: [], legText: 'Walk 12 min · 850 m', legMode: 'walk', navigateUrl: null, fromName: 'Hotel', ...over,
});
const trip = (stops: ItStop[][], over: Partial<Itinerary> = {}): Itinerary => ({
  title: 'Istanbul trip', dateRange: '', startDate: '2030-03-12', city: 'Istanbul', leftover: [],
  days: stops.map((s, i) => ({
    index: i, date: `2030-03-${12 + i}`, dateLabel: `Day ${i}`, weather: '', leaveText: '09:00', backText: '19:00', startStay: 'Hotel', endStay: 'Hotel', moved: false,
    rows: s, stops: s, links: [], summary: `${s.length} stops`,
  })),
  ...over,
});
const NOW = new Date('2030-01-01T10:20:30Z');
const lines = (s: string) => s.split('\r\n');

describe('escaping and folding', () => {
  it('escapes backslash, semicolon, comma and newlines (RFC 5545 3.3.11)', () => {
    expect(escapeText('a, b; c\\ d\nline2\r\nline3')).toBe('a\\, b\; c\\\\ d\\nline2\\nline3');
  });
  it('leaves short lines alone and folds at 75 octets with a leading space', () => {
    expect(foldLine('SUMMARY:short')).toBe('SUMMARY:short');
    const f = foldLine('X:' + 'a'.repeat(200)).split('\r\n');
    expect(f).toHaveLength(3);
    expect(new TextEncoder().encode(f[0]!).length).toBe(75);
    for (const l of f.slice(1)) {
      expect(l.startsWith(' ')).toBe(true);
      expect(new TextEncoder().encode(l).length).toBeLessThanOrEqual(75);
    }
    expect(f.map((l, i) => (i ? l.slice(1) : l)).join('')).toBe('X:' + 'a'.repeat(200)); // unfolding restores it
  });
  it('never splits a multi-byte character (Arabic, Turkish, emoji)', () => {
    const text = 'SUMMARY:' + 'مقهى الاختبار çiçek lokantası İstanbul ☕ '.repeat(6);
    const f = foldLine(text).split('\r\n');
    expect(f.length).toBeGreaterThan(2);
    for (const l of f) expect(new TextEncoder().encode(l).length).toBeLessThanOrEqual(75);
    expect(f.map((l, i) => (i ? l.slice(1) : l)).join('')).toBe(text);
    expect(f.join('')).not.toContain('�');
  });
});

describe('times', () => {
  it('floating local time without Z or TZID', () => {
    expect(floating('2030-03-12', 9 * 60 + 5)).toBe('20300312T090500');
  });
  it('past midnight rolls to the next date', () => {
    expect(floating('2030-03-12', 24 * 60 + 30)).toBe('20300313T003000');
    expect(floating('2030-12-31', 25 * 60)).toBe('20310101T010000');
  });
  it('all-day dates', () => {
    expect(dateOnly('2030-02-28')).toBe('20300228');
    expect(dateOnly('2030-02-28', 1)).toBe('20300301');
  });
});

describe('the calendar file', () => {
  const ics = buildIcs(trip([[stop()]]), { now: NOW });
  it('has the required envelope, CRLF line ends and a final CRLF', () => {
    const l = lines(ics);
    expect(l[0]).toBe('BEGIN:VCALENDAR');
    expect(l).toContain('VERSION:2.0');
    expect(l).toContain('PRODID:-//Detour//Trip planner//EN');
    expect(l[l.length - 2]).toBe('END:VCALENDAR');
    expect(l[l.length - 1]).toBe('');
    expect(ics.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
  });
  it('one event per stop with floating times, location, geo, description and DTSTAMP', () => {
    const l = lines(ics);
    expect(l).toContain('DTSTART:20300312T091500');
    expect(l).toContain('DTEND:20300312T100000');
    expect(l).toContain('DTSTAMP:20300101T102030Z'.replace('2030', '2030'));
    expect(l).toContain('SUMMARY:Test Cafe');
    expect(l).toContain('LOCATION:1 Test St\\, Testville');
    expect(l).toContain('GEO:41.01;28.97');
    const desc = ics.replace(/\r\n /g, '');
    expect(desc).toContain('DESCRIPTION:Type: Café\\nTime spent: 45 min\\nTravel from Hotel: Walk 12 min · 850 m\\nGoogle Maps: https://www.google.com/maps?cid=7');
  });
  it('adds an all-day "Detour — Day N" event per day unless switched off', () => {
    const l = lines(ics);
    expect(l).toContain('DTSTART;VALUE=DATE:20300312');
    expect(l).toContain('DTEND;VALUE=DATE:20300313');
    expect(ics).toContain('SUMMARY:Detour — Day 1');
    expect(buildIcs(trip([[stop()]]), { now: NOW, dayEvents: false })).not.toContain('VALUE=DATE');
  });
  it('uses "lat,lng" when there is no address', () => {
    expect(lines(buildIcs(trip([[stop({ address: '' })]]), { now: NOW }))).toContain('LOCATION:41.01\\,28.97');
  });
  it('a stop past midnight ends on the next date', () => {
    const l = lines(buildIcs(trip([[stop({ arrive: 23 * 60 + 30, depart: 24 * 60 + 40 })]]), { now: NOW }));
    expect(l).toContain('DTSTART:20300312T233000');
    expect(l).toContain('DTEND:20300313T004000');
  });
  it('UIDs are stable across runs, unique per event, and survive a stay-change day', () => {
    const t = trip([[stop(), stop({ placeId: 'p2', name: 'B' })], [stop({ placeId: 'p3' })]]);
    t.days[1]!.moved = true;
    const a = buildIcs(t, { now: NOW });
    const b = buildIcs(t, { now: new Date('2031-05-05T00:00:00Z') });
    const uids = (s: string) => lines(s).filter((x) => x.startsWith('UID:'));
    expect(uids(a)).toEqual(uids(b));
    expect(new Set(uids(a)).size).toBe(uids(a).length);
    expect(uids(a)).toHaveLength(5);
    expect(a).toContain('DTSTART;VALUE=DATE:20300313');
  });
  it('every physical line is at most 75 octets, even with long Arabic and Turkish names', () => {
    const long = stop({ name: 'مقهى الاختبار الكبير جدا ' + 'Çiçek Test Lokantası '.repeat(5), address: 'شارع الاختبار، عمان، الأردن ' + 'Test Sk. '.repeat(12) });
    const out = buildIcs(trip([[long]]), { now: NOW });
    for (const l of lines(out)) expect(new TextEncoder().encode(l).length).toBeLessThanOrEqual(75);
    expect(out.replace(/\r\n /g, '')).toContain('SUMMARY:مقهى الاختبار الكبير جدا');
  });
  it('carries no Google rating, price or Google hours', () => {
    expect(ics).not.toMatch(/rating|★|priceLevel/i);
  });
});

describe('file name', () => {
  it('detour-<city>-<start>.ics', () => {
    expect(icsFileName({ city: 'İstanbul Çiçek', startDate: '2030-03-12' })).toBe('detour-istanbul-cicek-2030-03-12.ics');
    expect(icsFileName({ city: '', startDate: '2030-03-12' })).toBe('detour-trip-2030-03-12.ics');
  });
});
