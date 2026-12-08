import { describe, expect, it } from 'vitest';
import type { Day, Leg } from '@detour/shared';
import { dayDateLabel, dayView, fmtDist, fmtDur, legCrossing, makeLookup, warningText } from './annotate';
import { place, stay } from './testkit';

describe('annotate', () => {
  it('legCrossing', () => {
    expect(legCrossing({ countryCode: 'TR', city: 'A' }, { countryCode: 'GR', city: 'B' })).toBe('border');
    expect(legCrossing({ countryCode: 'TR', city: 'A' }, { countryCode: 'TR', city: 'B' })).toBe('city');
    expect(legCrossing({ countryCode: 'TR', city: 'A' }, { countryCode: 'TR', city: 'A' })).toBeNull();
    expect(legCrossing({ city: 'A' }, { city: 'B' })).toBeNull();
    expect(legCrossing(undefined, { countryCode: 'TR' })).toBeNull();
  });

  it('warning texts match the prototype', () => {
    expect(warningText({ kind: 'before-open', waitMin: 25, opensAt: 600 })).toBe('Opens 10:00 — 25 min wait');
    expect(warningText({ kind: 'cut-short', lostMin: 20, closesAt: 1020 })).toBe('Closes 17:00 — visit cut by 20 min');
    expect(warningText({ kind: 'closed' }, { closesAt: 1020 })).toBe('Closed by the time you arrive (17:00)');
    expect(warningText({ kind: 'closed' })).toBe('Closed by the time you arrive');
    expect(warningText({ kind: 'closed-today' })).toBe('Closed on this day');
  });

  it('formats like the prototype', () => {
    expect(fmtDur(45)).toBe('45 min');
    expect(fmtDur(60)).toBe('1 h');
    expect(fmtDur(80)).toBe('1 h 20');
    expect(fmtDist(850)).toBe('850 m');
    expect(fmtDist(1234)).toBe('1.2 km');
    expect(dayDateLabel('2030-03-04')).toMatch(/^Mon,? 4 Mar$/);
  });

  it('dayView orders a stay-change day: start, legs/stops/meals, back leg, end(moved)', () => {
    const places = [
      place('a', 40, 10, { city: 'X', countryCode: 'TR', hours: [[], [{ open: 600, close: 1020 }], [], [], [], [], []] }),
      place('b', 40.1, 10.1, { city: 'Y', countryCode: 'TR' }),
    ];
    const stays = [stay('s1', 40, 10.001), stay('s2', 40.1, 10.101, 1)];
    const lk = makeLookup(places, stays, () => 'TR');
    const leg = (fromId: string, toId: string, mode: 'walk' | 'drive', sec: number, m: number): Leg => ({ fromId, toId, mode, durationSec: sec, distanceM: m, cost: mode === 'drive' ? 12 : 0 });
    const day: Day = {
      index: 0,
      date: '2030-03-04',
      startStayId: 's1',
      endStayId: 's2',
      leave: 540,
      back: 1100,
      lateMin: 0,
      stops: [
        { placeId: 'a', legIn: leg('stay:s1', 'a', 'walk', 300, 400), arrive: 545, depart: 605, dwellMin: 60, warnings: [{ kind: 'closed' }] },
        { placeId: 'b', legIn: leg('a', 'b', 'drive', 1800, 15000), arrive: 640, depart: 700, dwellMin: 60, warnings: [] },
      ],
      legBack: leg('b', 'stay:s2', 'walk', 120, 100),
      meals: [{ kind: 'lunch', afterStop: 0, start: 610, durationMin: 50 }],
      walkSec: 420,
      driveSec: 1800,
      walkM: 500,
      driveM: 15000,
      cost: 12,
      locked: false,
    };
    const v = dayView(day, lk);
    expect(v.items.map((i) => i.kind)).toEqual(['start', 'leg', 'stop', 'meal', 'leg', 'stop', 'leg', 'end']);
    expect(v.moved).toBe(true);
    const end = v.items[7]!;
    expect(end.kind === 'end' && end.moved).toBe(true);
    const l2 = v.items[4]!;
    expect(l2.kind === 'leg' && l2.cross).toBe('city');
    expect(l2.kind === 'leg' && l2.text).toBe('Drive 30 min · 15.0 km');
    const s0 = v.items[2]!;
    expect(s0.kind === 'stop' && s0.warnings).toEqual(['Closed by the time you arrive (17:00)']);
    expect(v.driveText).toBe('30 min');
    expect(v.items[0]!.kind === 'start' && v.items[0]!.name).toBe('Stay s1');
  });
});
