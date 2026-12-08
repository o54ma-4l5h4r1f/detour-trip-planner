import type { Place } from '@detour/shared';
import { describe, expect, it } from 'vitest';
import { reverseCityResolver } from './cityResolver';

const p = (id: string): Place => ({ id, name: id, coords: { lat: 1, lng: 2 }, coordsSource: 'export', mapsUrl: '', category: 'other', categorySource: 'guess', mustSee: false, source: 'import' });

describe('reverseCityResolver', () => {
  it('maps geocoder answers to city/region and skips unanswered places', async () => {
    const r = reverseCityResolver({
      reverse: async () => ({}),
      reverseBatch: async (pts) => ({ results: { [pts[0]!.id]: { city: 'Testville', region: 'Test State' } }, pending: pts.slice(1).map((x) => x.id) }),
    });
    const out = await r.resolve([p('a'), p('b')]);
    expect(out.get('a')).toEqual({ city: 'Testville', region: 'Test State' });
    expect(out.has('b')).toBe(false);
  });
});
