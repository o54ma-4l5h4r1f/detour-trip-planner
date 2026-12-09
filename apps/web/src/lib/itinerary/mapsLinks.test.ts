import { describe, expect, it } from 'vitest';
import { dayLinks, directionsUrl, legLink, MAX_WAYPOINTS } from './mapsLinks';

const pt = (i: number) => ({ lat: 41 + i * 0.001, lng: 29 - i * 0.002 });
const route = (n: number, mode: 'walk' | 'drive' = 'drive') => ({ points: Array.from({ length: n }, (_, i) => pt(i)), legModes: Array.from({ length: n - 1 }, () => mode) });
const q = (url: string) => new URL(url).searchParams;

describe('directions URL', () => {
  it('uses coordinates, encodes commas and pipes, and the documented parameter names', () => {
    const u = directionsUrl(pt(0), pt(3), [pt(1), pt(2)], 'driving')!;
    expect(u.startsWith('https://www.google.com/maps/dir/?api=1&')).toBe(true);
    expect(u).toContain('origin=41%2C29');
    expect(u).toContain('waypoints=41.001%2C28.998%7C41.002%2C28.996');
    expect(u).not.toMatch(/[|]/); // pipes never appear raw
    const p = q(u);
    expect(p.get('origin')).toBe('41,29');
    expect(p.get('destination')).toBe('41.003,28.994');
    expect(p.get('waypoints')).toBe('41.001,28.998|41.002,28.996');
    expect(p.get('travelmode')).toBe('driving');
  });
  it('rounds to 6 decimals and leaves waypoints out when there are none', () => {
    const u = directionsUrl({ lat: 41.123456789, lng: -0.5 }, pt(1), [], 'walking')!;
    expect(q(u).get('origin')).toBe('41.123457,-0.5');
    expect(q(u).has('waypoints')).toBe(false);
    expect(q(u).get('travelmode')).toBe('walking');
  });
  it('a leg link is origin to destination in the leg mode', () => {
    expect(q(legLink(pt(0), pt(1), 'walk')!).get('travelmode')).toBe('walking');
    expect(q(legLink(pt(0), pt(1), 'drive')!).get('travelmode')).toBe('driving');
  });
});

describe('a day', () => {
  it('start stay = origin, end stay = destination, stops = waypoints', () => {
    const [l] = dayLinks(route(5));
    const p = q(l!.url);
    expect(p.get('origin')).toBe('41,29');
    expect(p.get('destination')).toBe('41.004,28.992');
    expect(p.get('waypoints')!.split('|')).toHaveLength(3);
    expect(l).toMatchObject({ part: 1, parts: 1, waypoints: 3 });
  });
  it('is walking only when every leg is walked', () => {
    expect(dayLinks(route(4, 'walk'))[0]!.mode).toBe('walking');
    const mixed = route(4, 'walk');
    mixed.legModes[1] = 'drive';
    expect(dayLinks(mixed)[0]!.mode).toBe('driving');
  });
  it('9 waypoints still fit one link; 10 are split into consecutive parts sharing the split point', () => {
    expect(dayLinks(route(MAX_WAYPOINTS + 2))).toHaveLength(1);
    const links = dayLinks(route(MAX_WAYPOINTS + 3)); // 12 points = 10 stops + 2 stays
    expect(links).toHaveLength(2);
    const a = q(links[0]!.url);
    const b = q(links[1]!.url);
    expect(a.get('waypoints')!.split('|')).toHaveLength(9);
    expect(a.get('destination')).toBe(b.get('origin')); // overlap at the split point
    expect(b.get('destination')).toBe('41.011,28.978'); // the end stay
    expect(links.map((l) => [l.part, l.parts])).toEqual([[1, 2], [2, 2]]);
  });
  it('splits a long day into as many parts as needed, none over 9 waypoints, and covers every point once', () => {
    const r = route(32);
    const links = dayLinks(r);
    expect(links).toHaveLength(4);
    const seen: string[] = [];
    links.forEach((l, i) => {
      const p = q(l.url);
      const way = p.get('waypoints')?.split('|') ?? [];
      expect(way.length).toBeLessThanOrEqual(9);
      seen.push(...(i === 0 ? [p.get('origin')!] : []), ...way, p.get('destination')!);
    });
    expect(seen).toHaveLength(32);
  });
  it('a part that is entirely walked is walking even when another part is driven', () => {
    const r = route(13, 'walk');
    r.legModes[11] = 'drive';
    expect(dayLinks(r).map((l) => l.mode)).toEqual(['walking', 'driving']);
  });
  it('a stay-change day goes from one stay to the other', () => {
    const [l] = dayLinks({ points: [{ lat: 1, lng: 1 }, pt(1), { lat: 2, lng: 2 }], legModes: ['drive', 'drive'] });
    expect(q(l!.url).get('origin')).toBe('1,1');
    expect(q(l!.url).get('destination')).toBe('2,2');
  });
  it('no link without two points', () => {
    expect(dayLinks({ points: [pt(0)], legModes: [] })).toEqual([]);
  });
});
