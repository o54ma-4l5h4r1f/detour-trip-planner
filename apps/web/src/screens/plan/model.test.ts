import { describe, expect, it } from 'vitest';
import type { Day, Leg, PlanResult } from '@detour/shared';
import { dayView, makeLookup, type DayWeather } from '../../engine';
import { place, stay } from '../../engine/testkit';
import {
  clampView,
  dayFootnote,
  dayStats,
  hoursLabel,
  moveAnnouncement,
  nudgeAnnouncement,
  overviewDay,
  overviewStats,
  planHeading,
  unfitNote,
  visitStart,
  weatherView,
} from './model';

const leg = (fromId: string, toId: string, mode: 'walk' | 'drive', sec: number, m: number, cost = 0): Leg => ({ fromId, toId, mode, durationSec: sec, distanceM: m, cost });

const places = [
  place('a', 40, 10, { name: 'Blue Cafe', city: 'Alpha', countryCode: 'TR', hours: [[], [{ open: 600, close: 1020 }], [], [], [], [], []] }),
  place('b', 40.1, 10.1, { name: 'Red Tower', city: 'Beta', countryCode: 'GR', mustSee: true }),
];
const stays = [stay('s1', 40, 10.001), stay('s2', 40.1, 10.101, 1)];
const lookup = makeLookup(places, stays, () => 'TR');
const day = (over: Partial<Day> = {}): Day => ({
  index: 0,
  date: '2030-03-04', // Monday
  startStayId: 's1',
  endStayId: 's2',
  leave: 540,
  back: 1100,
  lateMin: 0,
  stops: [
    { placeId: 'a', legIn: leg('stay:s1', 'a', 'walk', 300, 400), arrive: 545, depart: 605, dwellMin: 60, warnings: [{ kind: 'before-open', waitMin: 55, opensAt: 600 }] },
    { placeId: 'b', legIn: leg('a', 'b', 'drive', 1800, 15000, 9), arrive: 640, depart: 700, dwellMin: 60, warnings: [] },
  ],
  legBack: leg('b', 'stay:s2', 'walk', 120, 100),
  meals: [{ kind: 'lunch', afterStop: 0, start: 610, durationMin: 50 }],
  walkSec: 420,
  driveSec: 1800,
  walkM: 500,
  driveM: 15000,
  cost: 9,
  locked: false,
  ...over,
});
const plan = (days: Day[], over: Partial<PlanResult> = {}): PlanResult => ({
  assignments: days.map((d) => ({ placeIds: d.stops.map((s) => s.placeId), locked: false })),
  days,
  leftover: [],
  unfitMustSees: [],
  totals: { stops: 2, walkLegs: 2, driveLegs: 1, walkSec: 420, driveSec: 1800, cost: 9, overBudget: false },
  ...over,
});

describe('plan overview model', () => {
  it('heading and stats', () => {
    expect(planHeading(3, ['Alpha', 'Beta', 'Alpha'])).toBe('3 days in Alpha & Beta');
    expect(planHeading(1, ['A', 'B', 'C'])).toBe('1 day in A & B & beyond');
    expect(planHeading(2, [])).toBe('2 days in —');
    const s = overviewStats(plan([day(), day({ index: 1, walkM: 1250, driveM: 2400 })], { totals: { stops: 4, walkLegs: 0, driveLegs: 0, walkSec: 0, driveSec: 0, cost: 250, overBudget: true } }), 'USD', 200, 'en-US');
    expect(s).toMatchObject({ places: 4, walkKm: '1.8', driveKm: 17, cost: '$250', costLabel: 'of $200', fill: 100, over: true });
    expect(overviewStats(plan([day()]), 'USD', null, 'en-US')).toMatchObject({ fill: null, over: false, costLabel: 'transport' });
    expect(overviewStats(plan([day()]), 'USD', 100, 'en-US').fill).toBe(9);
  });

  it('must-see leftover callout', () => {
    expect(unfitNote(0)).toBeNull();
    expect(unfitNote(1)).toBe('1 must-see didn’t fit — add a day or loosen the pace');
    expect(unfitNote(2)).toBe('2 must-sees didn’t fit — add a day or loosen the pace');
  });

  it('day card labels: sleeps-at, late, free', () => {
    const o = overviewDay(dayView(day({ lateMin: 45 }), lookup));
    expect(o).toMatchObject({ free: false, leave: '09:00', back: '18:20', sleeps: 'Stay s2', late: 'Back 45 min late' });
    const free = overviewDay(dayView(day({ stops: [], meals: [], endStayId: 's1', back: 540, legBack: leg('stay:s1', 'stay:s1', 'walk', 0, 0), walkSec: 0, driveSec: 0 }), lookup));
    expect(free).toMatchObject({ free: true, leave: null, back: null, sleeps: null, late: null });
  });

  it('weather: nothing without data, forecast vs typical titles', () => {
    expect(weatherView(null)).toBeNull();
    const w: DayWeather = { date: '2030-03-04', tMaxC: 18, code: 2, label: 'Partly cloudy', colour: '#9aa3b2', source: 'forecast' };
    expect(weatherView(w)).toEqual({ text: '18° Partly cloudy', colour: '#9aa3b2', title: 'Forecast' });
    expect(weatherView({ ...w, source: 'normal' })?.title).toBe('Typical for this date');
  });
});

describe('day detail model', () => {
  it('timeline order on a stay-change day with a wait for opening', () => {
    const v = dayView(day(), lookup);
    expect(v.items.map((i) => i.kind)).toEqual(['start', 'leg', 'stop', 'meal', 'leg', 'stop', 'leg', 'end']);
    const first = v.items[2]!;
    expect(first.kind === 'stop' && first.arriveText).toBe('09:05');
    expect(first.kind === 'stop' && first.warnings).toEqual(['Opens 10:00 — 55 min wait']);
    expect(visitStart(day().stops[0]!)).toBe('10:00');
    expect(visitStart(day().stops[1]!)).toBeNull();
    const end = v.items[7]!;
    expect(end.kind === 'end' && end.moved).toBe(true);
    const cross = v.items[4]!;
    expect(cross.kind === 'leg' && cross.cross).toBe('border');
  });

  it('stats: check in on a stay-change day, back otherwise', () => {
    const st = dayStats(day(), dayView(day(), lookup), 'USD', 'en-US');
    expect(st).toMatchObject({ leave: '09:00', backLabel: 'check in', onFoot: '7 min', cost: '$9.00', byCar: '30 min by car' });
    const same = day({ endStayId: 's1' });
    expect(dayStats(same, dayView(same, lookup), 'USD', 'en-US').backLabel).toBe('back');
  });

  it('opening hours for the weekday', () => {
    expect(hoursLabel(places[0]!.hours, '2030-03-04')).toBe('Open 10:00–17:00'); // Monday
    expect(hoursLabel(places[0]!.hours, '2030-03-05')).toBe('Closed today'); // Tuesday
    expect(hoursLabel([[], [{ open: 0, close: 1440 }], [], [], [], [], []], '2030-03-04')).toBe('Open 24 h');
    expect(hoursLabel([[], [{ open: 540, close: 780 }, { open: 840, close: 1500 }], [], [], [], [], []], '2030-03-04')).toBe('Open 09:00–13:00, 14:00–01:00');
    expect(hoursLabel(null, '2030-03-04')).toBeNull();
    expect(hoursLabel(undefined, '2030-03-04')).toBeNull();
  });

  it('announcements and view clamping', () => {
    expect(moveAnnouncement('Blue Café', 1, 3, 4)).toBe('Moved Blue Café to Day 2, position 3 of 4');
    expect(moveAnnouncement('Blue Café', 1, 1, 1)).toBe('Moved Blue Café to Day 2, position 1');
    expect(moveAnnouncement('Blue Café', -1, 1, 1)).toBe('Moved Blue Café to Later');
    expect(nudgeAnnouncement('X', 2, 3, true)).toBe('Moved X to position 2 of 3');
    expect(nudgeAnnouncement('X', 3, 3, false)).toBe('X is already last');
    expect(clampView(4, 3)).toBe('all');
    expect(clampView(2, 3)).toBe(2);
    expect(clampView('board', 0)).toBe('board');
    expect(dayFootnote(false)).toContain('estimates');
    expect(dayFootnote(true)).toContain('real road times');
  });
});
