import { MemoryCache } from '@detour/providers';
import type { Place } from '@detour/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTripEngine } from '../../engine';
import { fakeRouting, grid } from '../../engine/testkit';
import { setEngine } from '../../state/engine';
import { useStore } from '../../state/store';
import { selectDayViews, selectLookup } from '../../state/tripSelectors';
import { resetTripRuntime } from '../../state/tripSlice';
import { buildBoard } from './model';

const stats = { total: 0, withCoords: 0, recoveredFromUrl: 0, unresolved: 0, duplicatesRemoved: 0, missingCountry: 0, skipped: 0 };
const S = () => useStore.getState();

function open(n: number, over: (p: Place, i: number) => Partial<Place> = () => ({})): void {
  const places = grid(n).map((p, i) => ({ ...p, name: `Stop ${i}`, countryCode: 'AA', city: 'Testville', ...over(p, i) }));
  S().loadImport(places, [], stats);
  S().toggleCountry('AA');
  S().setStep('setup');
}
const board = () => {
  const s = S();
  return buildBoard({ views: selectDayViews(s), plan: s.plan!, lookup: selectLookup(s)!, currency: s.settings.currency, locale: 'en-GB' });
};

beforeEach(() => {
  setEngine(
    createTripEngine({
      routing: fakeRouting(),
      weather: { days: async () => [] },
      fx: { rates: async (b: string) => ({ base: b, rates: {} as Record<string, number> }) },
      cache: new MemoryCache(),
    }),
  );
  S().startOver();
});
afterEach(() => {
  resetTripRuntime();
  setEngine(null);
});

describe('board view-model', () => {
  it('one column per day with times, stats and the stay rows', () => {
    open(12);
    const b = board();
    expect(b.columns).toHaveLength(S().settings.days);
    const c = b.columns[0]!;
    expect(c.day).toBe(0);
    expect(c.times).toMatch(/^\d\d:\d\d → \d\d:\d\d$/);
    expect(c.stats).toMatch(/^\d+ stops? · .+ walk · .+ drive · /);
    expect(c.startName).toBe('Your stay');
    expect(c.endLabel).toBe('Back at');
    expect(c.locked).toBe(false);
    expect(c.colour).toMatch(/^#/);
    expect(c.rows.some((r) => r.kind === 'leg')).toBe(true);
  });

  it('cards carry arrival, time spent and type; legs say walk or drive', () => {
    open(8);
    const cards = board().columns.flatMap((c) => c.rows.flatMap((r) => (r.kind === 'card' ? [r.card] : [])));
    expect(cards.length).toBeGreaterThan(0);
    for (const k of cards) expect(k.meta).toMatch(/^\d\d:\d\d · (\d+ min|\d+ h( \d+)?) · Culture$/);
    const legs = board().columns.flatMap((c) => c.rows.flatMap((r) => (r.kind === 'leg' ? [r] : [])));
    for (const l of legs) expect(l.text).toMatch(/^(Walk|Drive) /);
  });

  it('nudge buttons are disabled at the ends of a day only', () => {
    open(12);
    const day = board().columns.find((c) => c.rows.filter((r) => r.kind === 'card').length >= 3)!;
    const cards = day.rows.flatMap((r) => (r.kind === 'card' ? [r.card] : []));
    expect(cards[0]!.canUp).toBe(false);
    expect(cards[0]!.canDown).toBe(true);
    expect(cards[1]!.canUp && cards[1]!.canDown).toBe(true);
    expect(cards[cards.length - 1]!.canDown).toBe(false);
    expect(cards[cards.length - 1]!.canUp).toBe(true);
  });

  it('a one-stop day has both disabled', () => {
    open(12);
    const id = board().columns[0]!.rows.flatMap((r) => (r.kind === 'card' ? [r.card.id] : []));
    for (const i of id.slice(1)) S().movePlaceTo(i, 1);
    const only = board().columns[0]!.rows.flatMap((r) => (r.kind === 'card' ? [r.card] : []));
    expect(only).toHaveLength(1);
    expect(only[0]).toMatchObject({ canUp: false, canDown: false });
  });

  it('leftover column: meta "<Type> · <City>", must-sees flagged, no stop times', () => {
    open(30, (_, i) => ({ mustSee: i === 0 }));
    S().setDays(1);
    const b = board();
    expect(b.later.length).toBeGreaterThan(0);
    for (const k of b.later) {
      expect(k.meta).toBe('Culture · Testville');
      expect(k.arrive).toBeUndefined();
    }
    S().movePlaceTo(b.columns[0]!.rows.flatMap((r) => (r.kind === 'card' ? [r.card.id] : []))[0]!, -1);
    expect(board().later.length).toBe(b.later.length + 1);
  });

  it('shows the lock state and "late" for an overfilled day', () => {
    open(12);
    S().toggleLock(0);
    expect(board().columns[0]!.locked).toBe(true);
    S().setBackBy(10 * 60 + 5);
    S().setLeaveTime(9 * 60);
    for (const c of board().columns) if (c.late) expect(c.late).toMatch(/ late$/);
    // push every stop onto day 1 so it overruns
    const ids = board().columns.flatMap((c) => c.rows.flatMap((r) => (r.kind === 'card' ? [r.card.id] : [])));
    for (const id of ids) S().movePlaceTo(id, 1);
    expect(board().columns[1]!.late).toMatch(/^.+ late$/);
  });

  it('weather is shown only when known', () => {
    open(6);
    const s = S();
    const w = { date: '2030-01-01', tMaxC: 21, code: 0, label: 'Clear' as const, colour: '#e3a81a', source: 'forecast' as const };
    const b = buildBoard({ views: selectDayViews(s), plan: s.plan!, lookup: selectLookup(s)!, currency: 'USD', weather: [w, null] });
    expect(b.columns[0]!.weather).toEqual({ colour: '#e3a81a', text: '21°' });
    expect(b.columns[1]!.weather).toBeNull();
  });
});
