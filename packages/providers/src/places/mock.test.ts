import { CATEGORIES } from '@detour/shared';
import { describe, expect, it } from 'vitest';
import { categoryFromName, MOCK_NAMES, MockPlacesProvider } from './mock';
import { opensAfter21 } from './types';

const p = new MockPlacesProvider();
const q = { lat: 41.38, lng: 2.17, radiusM: 2000 };

describe('MockPlacesProvider', () => {
  it('is deterministic', async () => {
    const ref = { name: 'Riverside Grill', lat: 1.5, lng: 2.5 };
    expect(await p.details(ref)).toEqual(await p.details(ref));
    expect(await p.nearby(q)).toEqual(await p.nearby(q));
    expect(await p.nearby(q)).not.toEqual(await p.nearby({ ...q, lat: 41.5 }));
  });

  it('details: shape, ranges, hours by category', async () => {
    const d = (await p.details({ name: 'City Museum', lat: 1, lng: 1 }))!;
    expect(d.category).toBe('culture');
    expect(d.mock).toBe(true);
    expect(d.rating!).toBeGreaterThanOrEqual(3.6);
    expect(d.rating!).toBeLessThanOrEqual(4.9);
    expect(d.photos.length).toBeGreaterThanOrEqual(3);
    expect(d.photos.length).toBeLessThanOrEqual(5);
    expect(d.hours![1]).toEqual([]); // closed Monday
    expect(d.hours![2]).toEqual([{ open: 540, close: 1020 }]);
    expect(d.popularTimes).toHaveLength(7);
    for (const row of d.popularTimes!) {
      expect(row).toHaveLength(24);
      expect(row.every((v) => v >= 0 && v <= 100)).toBe(true);
    }
    expect((await p.details({ name: 'Harbour Viewpoint' }))!.hours![3]).toEqual([{ open: 0, close: 1440 }]);
    expect((await p.details({ name: 'Corner Bistro' }))!.hours![3]).toEqual([{ open: 660, close: 1380 }]);
    expect((await p.details({ name: 'Old Town Café' }))!.hours![3]).toEqual([{ open: 480, close: 1320 }]);
    expect((await p.details({ name: 'Central Market' }))!.hours![3]).toEqual([{ open: 600, close: 1320 }]);
  });

  it('details without coordinates is unresolved; no identity -> null', async () => {
    const d = (await p.details({ ftid: '0xabc:0x123', name: 'Somewhere' }))!;
    expect(d.coords).toBeNull();
    expect(d.resolved).toBe(false);
    expect(await p.details({})).toBeNull();
  });

  it('name keywords map every synthetic name to its own category', () => {
    for (const c of CATEGORIES) for (const n of MOCK_NAMES[c]) expect(categoryFromName(n), n).toBe(c);
  });

  it('nearby: 25..40 base places within radius, sorted by distance', async () => {
    const all = await p.nearby({ ...q, limit: 60 });
    expect(all.length).toBeGreaterThanOrEqual(25);
    expect(all.length).toBeLessThanOrEqual(40);
    expect(new Set(all.map((x) => x.name)).size).toBe(all.length);
    for (const x of all) {
      const dLat = (x.coords!.lat - q.lat) * 111320;
      const dLng = (x.coords!.lng - q.lng) * 111320 * Math.cos((q.lat * Math.PI) / 180);
      expect(Math.hypot(dLat, dLng)).toBeLessThanOrEqual(q.radiusM + 5);
    }
  });

  it('nearby honours filters', async () => {
    const cafes = await p.nearby({ ...q, categories: ['cafe', 'viewpoint'], limit: 60 });
    expect(cafes.length).toBeGreaterThan(0);
    expect(cafes.every((x) => x.category === 'cafe' || x.category === 'viewpoint')).toBe(true);
    const rated = await p.nearby({ ...q, minRating: 4.5, minRatings: 500, maxPrice: 1, limit: 60 });
    for (const x of rated) {
      expect(x.rating!).toBeGreaterThanOrEqual(4.5);
      expect(x.ratingCount!).toBeGreaterThanOrEqual(500);
      expect(x.priceLevel!).toBeLessThanOrEqual(1);
    }
    const late = await p.nearby({ ...q, openAfter21: true, limit: 60 });
    expect(late.length).toBeGreaterThan(0);
    expect(late.every((x) => opensAfter21(x.hours))).toBe(true);
    expect(late.some((x) => x.category === 'culture')).toBe(false);
    expect(await p.nearby({ ...q, limit: 3 })).toHaveLength(3);
    // Filters only ever shrink the unfiltered set.
    const base = new Set((await p.nearby({ ...q, limit: 60 })).map((x) => x.placeId));
    expect(late.every((x) => base.has(x.placeId))).toBe(true);
  });

  it('a nearby result and its details agree', async () => {
    const n = (await p.nearby(q))[0]!;
    const d = (await p.details({ name: n.name, lat: n.coords!.lat, lng: n.coords!.lng }))!;
    expect(d.rating).toBe(n.rating);
    expect(d.category).toBe(n.category);
  });

  it('photo is a cacheable SVG', async () => {
    const r = await p.photo('mock-food-0000abcd-1', 640);
    expect(r.headers.get('content-type')).toContain('image/svg+xml');
    const svg = await r.text();
    expect(svg).toContain('<svg');
    expect(svg).toContain('Food');
    expect(await (await p.photo('mock-food-0000abcd-1', 640)).text()).toBe(svg);
  });
});

describe('photoDataUrl', () => {
  it('returns a decodable inline SVG data URL', () => {
    const url = p.photoDataUrl('mock-cafe-0000abcd-2', 320);
    expect(url.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true);
    expect(decodeURIComponent(url.split(',').slice(1).join(','))).toContain('<svg');
    expect(() => p.photoDataUrl('nope', 100)).toThrow();
  });
});
