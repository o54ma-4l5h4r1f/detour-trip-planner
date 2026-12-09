import { MemoryCache } from '@detour/providers';
import { describe, expect, it } from 'vitest';
import { createTripEngine } from '../../engine';
import { fakeRouting, grid, settings, stay } from '../../engine/testkit';
import { buildItinerary } from './model';
import { buildIcs } from './ics';
import { itineraryText } from './text';

const engine = () => createTripEngine({ routing: fakeRouting(), weather: { days: async () => [] }, fx: { rates: async (b) => ({ base: b, rates: {} }) }, cache: new MemoryCache() });
const build = (stays = [stay('s1', 40.002, 10.002)], places = grid(8), days = 2) => {
  const st = { places, stays, settings: settings({ days }), assignments: [], leftover: [], dwellOverrides: {}, hold: [] };
  const plan = engine().replan(st);
  return { plan, places, stays, settings: st.settings };
};

describe('itinerary model', () => {
  it('lists every stop with its leg, time and a coordinate-based navigate link', () => {
    const it = buildItinerary(build());
    expect(it.days).toHaveLength(2);
    const d = it.days[0]!;
    expect(d.stops.length).toBeGreaterThan(0);
    for (const s of d.stops) {
      expect(s.legText).toMatch(/^(Walk|Drive) /);
      expect(s.navigateUrl).toMatch(/^https:\/\/www\.google\.com\/maps\/dir\/\?api=1&origin=/);
    }
    const l = d.links[0]!;
    expect(new URL(l.url).searchParams.get('origin')).toBe('40.002,10.002');
    expect(new URL(l.url).searchParams.get('destination')).toBe('40.002,10.002'); // back to the same stay
    expect(it.dateRange).toContain('2030');
    expect(it.title).toBe('Your trip');
  });

  it('a day that changes stay goes from one stay to the next', () => {
    const it = buildItinerary(build([stay('s1', 40.002, 10.002, 0), stay('s2', 40.05, 10.05, 1)], grid(8), 3));
    const moved = it.days.find((d) => d.moved);
    expect(moved).toBeDefined();
    const p = new URL(moved!.links[0]!.url).searchParams;
    expect(p.get('origin')).not.toBe(p.get('destination'));
    expect(moved!.endStay).toBe('Stay s2');
  });

  it('leaves Google-derived content out of every output', () => {
    const open = [0, 1, 2, 3, 4, 5, 6].map(() => [{ open: 1020, close: 1200 }]) as never; // evening hours: the morning stops get a "before opening" note
    const g = grid(8).map((p) => ({ ...p, hours: open, hoursSource: 'google' as const, rating: 4.9, ratingCount: 1000 }));
    const b = build(undefined, g);
    expect(b.plan.days.flatMap((d) => d.stops).some((s) => s.warnings.length > 0)).toBe(true); // the plan itself does warn ...
    const it = buildItinerary(b);
    expect(it.days.flatMap((d) => d.stops).every((s) => s.warnings.length === 0)).toBe(true); // ... the outputs do not repeat it
    const out = buildIcs(it) + itineraryText(it) + JSON.stringify(it);
    expect(out).not.toMatch(/4\.9|rating|★/i);
  });

  it('keeps hours warnings that come from the keyless sources', () => {
    const evening = [0, 1, 2, 3, 4, 5, 6].map(() => [{ open: 1020, close: 1200 }]) as never;
    const b = build(undefined, grid(8).map((p) => ({ ...p, hours: evening })));
    const it = buildItinerary(b);
    expect(it.days.flatMap((d) => d.stops).some((s) => s.warnings.length > 0)).toBe(true);
  });
});
