import { describe, expect, it } from 'vitest';
import { haversineM, stayNodeId } from '@detour/shared';
import type { DayAssignment, PlanInput, TaxiTariff, WeeklyHours } from '@detour/shared';
import { plan, schedule, straightLineMatrix, tidyDay } from './index';
import { H, baseSettings, everyDay, lineInput, lineMatrix, place, stay } from './fixtures';

const day = (...placeIds: string[]): DayAssignment => ({ placeIds, locked: false });
const lockedDay = (...placeIds: string[]): DayAssignment => ({ placeIds, locked: true });
const ids = (r: { assignments: DayAssignment[] }): string[][] => r.assignments.map((a) => a.placeIds);

describe('straightLineMatrix', () => {
  const a = { id: 'a', coords: { lat: 48.85, lng: 2.35 } };
  const b = { id: 'b', coords: { lat: 48.859, lng: 2.35 } }; // ~1 km north
  const c = { id: 'c', coords: { lat: 49.3, lng: 2.35 } }; // ~50 km north
  const m = straightLineMatrix([a, b, c]);

  it('is symmetric with a zero diagonal', () => {
    for (const t of [m.walkSec, m.driveSec, m.walkM, m.driveM]) {
      for (let i = 0; i < 3; i++) {
        expect(t[i]![i]).toBe(0);
        for (let j = 0; j < 3; j++) expect(t[i]![j]).toBe(t[j]![i]);
      }
    }
  });

  it('applies the 1.3 detour factor, 4.8 km/h walking and a 4 min drive overhead', () => {
    const hv = haversineM(a.coords, b.coords);
    expect(m.walkM[0]![1]).toBeCloseTo(hv * 1.3, -1);
    expect(m.walkSec[0]![1]).toBeCloseTo((m.walkM[0]![1]! / 4800) * 3600, -1);
    const driveMoving = m.driveSec[0]![1]! - 240;
    const kmhShort = m.driveM[0]![1]! / 1000 / (driveMoving / 3600);
    const kmhLong = m.driveM[0]![2]! / 1000 / ((m.driveSec[0]![2]! - 240) / 3600);
    expect(kmhShort).toBeGreaterThan(24);
    expect(kmhShort).toBeLessThan(30);
    expect(kmhLong).toBeGreaterThan(60);
    expect(kmhLong).toBeLessThanOrEqual(70);
  });
});

describe('schedule: timing basics', () => {
  it('leave 09:00, 20 min walk, 60 min dwell → arrive 09:20, depart 10:20, back 10:40', () => {
    const input = lineInput([[place('a'), 1.6]]);
    const r = schedule([day('a')], [], input);
    const d = r.days[0]!;
    expect(d.leave).toBe(540);
    expect(d.stops[0]).toMatchObject({ placeId: 'a', arrive: 560, depart: 620, dwellMin: 60, warnings: [] });
    expect(d.stops[0]!.legIn).toEqual({
      fromId: stayNodeId('h'),
      toId: 'a',
      mode: 'walk',
      durationSec: 1200,
      distanceM: 1600,
      cost: 0,
    });
    expect(d.legBack).toMatchObject({ fromId: 'a', toId: stayNodeId('h'), mode: 'walk' });
    expect(d.back).toBe(640);
    expect(d.lateMin).toBe(0);
    expect(d.date).toBe('2026-06-01');
  });

  it('keeps the given order verbatim, even when it is a poor order', () => {
    const input = lineInput([
      [place('a'), 1],
      [place('b'), 2],
      [place('c'), 3],
    ]);
    const r = schedule([day('c', 'a', 'b')], [], input);
    expect(ids(r)).toEqual([['c', 'a', 'b']]);
    expect(r.days[0]!.stops.map((s) => s.placeId)).toEqual(['c', 'a', 'b']);
  });
});

describe('rule 1: day window', () => {
  const input = lineInput([[place('a'), 1.6]], { settings: { backBy: 595 } });

  it('schedule allows a late day and reports lateMin', () => {
    const r = schedule([day('a')], [], input);
    expect(r.days[0]!.back).toBe(640);
    expect(r.days[0]!.lateMin).toBe(45);
  });

  it('plan never produces a late day', () => {
    const r = plan(input);
    expect(r.days[0]!.lateMin).toBe(0);
    expect(r.leftover).toEqual(['a']);
  });
});

describe('rule 2: mode per leg and taxi cost', () => {
  it.each([
    // [label, x km, walkLimit, mode, legCost]
    ['20 min walk ≤ 20 → walk', 1.6, 20, 'walk', 0],
    ['50 min walk > 20 → drive: 3 + 4 km·1 + 12 min·0.5 = 13', 4, 20, 'drive', 13],
    ['50 min walk ≤ 50 → walk', 4, 50, 'walk', 0],
  ] as const)('%s', (_label, x, walkLimitMin, mode, cost) => {
    const input = lineInput([[place('a'), x]], { settings: { walkLimitMin } });
    const r = schedule([day('a')], [], input);
    const d = r.days[0]!;
    expect(d.stops[0]!.legIn.mode).toBe(mode);
    expect(d.stops[0]!.legIn.cost).toBe(cost);
    expect(d.legBack.mode).toBe(mode);
    expect(d.cost).toBe(cost * 2);
    if (mode === 'drive') {
      expect(d.stops[0]!.legIn.durationSec).toBe(720);
      expect(d.stops[0]!.arrive).toBe(552);
      expect(d.driveSec).toBe(1440);
      expect(r.totals.driveLegs).toBe(2);
    } else {
      expect(r.totals.walkLegs).toBe(2);
    }
  });

  it('applies the taxi minimum fare', () => {
    const input = lineInput([[place('a'), 1.7]], {
      settings: { taxi: { base: 1, perKm: 1, perMin: 0.5, minimum: 8 } },
    });
    const r = schedule([day('a')], [], input);
    expect(r.days[0]!.stops[0]!.legIn.mode).toBe('drive');
    expect(r.days[0]!.stops[0]!.legIn.cost).toBe(8); // 1 + 1.7 + 3.7 = 6.4 < 8
    expect(r.totals.cost).toBe(16);
  });
});

describe('rule 3: stays', () => {
  const input: PlanInput = {
    places: [place('a1'), place('b1'), place('b2')],
    stays: [stay('A', 0), stay('B', 1)],
    settings: baseSettings({ days: 3 }),
    travel: lineMatrix([
      [stayNodeId('A'), 0],
      [stayNodeId('B'), 50],
      ['a1', 1],
      ['b1', 51],
      ['b2', 49],
    ]),
  };

  it('day d runs from the stay of night d-1 to the stay of night d; the last day returns to its start', () => {
    const r = schedule([day(), day(), day()], [], input);
    expect(r.days.map((d) => [d.startStayId, d.endStayId])).toEqual([
      ['A', 'A'],
      ['A', 'B'],
      ['B', 'B'],
    ]);
    // An empty hotel-change day still travels A → B.
    expect(r.days[1]!.legBack).toMatchObject({ fromId: stayNodeId('A'), toId: stayNodeId('B'), mode: 'drive' });
    expect(r.days[1]!.back).toBe(540 + 104);
    expect(r.days.map((d) => d.date)).toEqual(['2026-06-01', '2026-06-02', '2026-06-03']);
  });

  it('plan puts places near stay B on days that touch B', () => {
    const r = plan(input);
    expect(r.leftover).toEqual([]);
    expect(r.assignments[0]!.placeIds).not.toContain('b1');
    expect(r.assignments[0]!.placeIds).not.toContain('b2');
    expect(r.assignments[2]!.placeIds).not.toContain('a1');
  });
});

describe('rule 4: dwell and pace', () => {
  it.each([
    ['balanced', undefined, 50],
    ['relaxed', undefined, 65],
    ['packed', undefined, 40], // 37.5 rounded to 5
    ['relaxed', 17, 17], // override verbatim
  ] as const)('pace %s, override %s → dwell %i', (pace, override, dwell) => {
    const input = lineInput([[place('a', { visitMinutes: 50 }), 1.6]], {
      settings: { pace },
      ...(override === undefined ? {} : { dwellOverrides: { a: override } }),
    });
    const r = schedule([day('a')], [], input);
    expect(r.days[0]!.stops[0]!.dwellMin).toBe(dwell);
    expect(r.days[0]!.stops[0]!.depart).toBe(560 + dwell);
  });

  it('relaxed leaves slack, packed fills the window', () => {
    const counts = (['relaxed', 'balanced', 'packed'] as const).map((pace) => {
      const ps = Array.from({ length: 8 }, (_, i): [ReturnType<typeof place>, number] => [place(`p${i}`), 0.4]);
      const r = plan(lineInput(ps, { settings: { pace, backBy: 840 } }));
      expect(r.days[0]!.lateMin).toBe(0);
      return r.totals.stops;
    });
    // window 09:00–14:00, 5 min walk each way, same-spot hops:
    // relaxed 80 min dwell & 60 min slack → 2; balanced 60 & 15 → 4; packed 45 & 0 → 6
    expect(counts).toEqual([2, 4, 6]);
  });
});

describe('rule 5: opening hours', () => {
  // 2026-06-01 is a Monday (WeeklyHours index 1). Arrival at "a" is 09:20 (560).
  const monClosed: WeeklyHours = [[H(0, 1440)], [], [H(0, 1440)], [H(0, 1440)], [H(0, 1440)], [H(0, 1440)], [H(0, 1440)]];
  const sundayLate: WeeklyHours = [[H(1200, 1440 + 600)], [], [], [], [], [], []];

  it.each([
    ['no constraint (undefined)', undefined, [], 620],
    ['no constraint (null)', null, [], 620],
    ['open all day', everyDay(H(0, 1440)), [], 620],
    ['before-open waits', everyDay(H(600, 1000)), [{ kind: 'before-open', waitMin: 40, opensAt: 600 }], 660],
    ['cut-short', everyDay(H(500, 600)), [{ kind: 'cut-short', lostMin: 20, closesAt: 600 }], 600],
    ['closed (after last closing)', everyDay(H(400, 550)), [{ kind: 'closed' }], 620],
    ['closed-today', monClosed, [{ kind: 'closed-today' }], 620],
    ['previous night interval past midnight still counts', sundayLate, [{ kind: 'cut-short', lostMin: 20, closesAt: 600 }], 600],
  ] as const)('%s', (_label, hours, warnings, depart) => {
    const input = lineInput([[place('a', { hours: hours as WeeklyHours | null | undefined }), 1.6]]);
    const r = schedule([day('a')], [], input);
    expect(r.days[0]!.stops[0]!.warnings).toEqual(warnings);
    expect(r.days[0]!.stops[0]!.arrive).toBe(560);
    expect(r.days[0]!.stops[0]!.depart).toBe(depart);
  });

  it('plan chooses a day when the place is open', () => {
    const input = lineInput([[place('a', { hours: monClosed, mustSee: true }), 1.6]], { settings: { days: 2 } });
    const r = plan(input);
    expect(ids(r)).toEqual([[], ['a']]);
    expect(r.days[1]!.stops[0]!.warnings).toEqual([]);
  });

  it('plan leaves out a place that is closed on every trip day', () => {
    const input = lineInput([[place('a', { hours: everyDay(H(400, 500)) }), 1.6]]);
    expect(plan(input).leftover).toEqual(['a']);
  });

  it('plan orders stops to respect opening windows', () => {
    const input = lineInput([
      [place('p', { hours: everyDay(H(720, 1080)) }), 0.8],
      [place('q', { visitMinutes: 120 }), 2.4],
    ]);
    const r = plan(input);
    expect(ids(r)).toEqual([['q', 'p']]);
    expect(r.days[0]!.stops.flatMap((s) => s.warnings).filter((w) => w.kind !== 'before-open')).toEqual([]);
  });
});

describe('rule 6: must-sees first', () => {
  it('a must-see gets the space even if two closer places would fit instead', () => {
    const input = lineInput(
      [
        [place('n1'), 0.8],
        [place('n2'), 0.8],
        [place('m', { mustSee: true }), 1.6],
      ],
      { settings: { backBy: 700 } },
    );
    const r = plan(input);
    expect(ids(r)).toEqual([['m']]);
    expect(r.leftover).toEqual(['n1', 'n2']);
    expect(r.unfitMustSees).toEqual([]);
  });

  it('must-sees that cannot fit go to leftover and unfitMustSees', () => {
    const input = lineInput(
      [
        [place('m1', { mustSee: true }), 1.6],
        [place('m2', { mustSee: true }), 1.6],
        [place('n'), 0.1],
      ],
      { settings: { backBy: 700 } },
    );
    const r = plan(input);
    expect(r.totals.stops).toBe(1);
    expect(r.unfitMustSees).toHaveLength(1);
    expect(r.leftover).toEqual(expect.arrayContaining([...r.unfitMustSees, 'n']));
  });
});

describe('rule 7: locked days', () => {
  const places: [ReturnType<typeof place>, number][] = [
    [place('a'), 1],
    [place('b'), 2],
    [place('c'), 1.5],
    [place('d'), 0.5],
  ];

  it('keeps locked days verbatim and does not reuse their places', () => {
    const input = lineInput(places, {
      settings: { days: 2 },
      previous: [lockedDay('b', 'd', 'a'), day('c')],
    });
    const r = plan(input);
    expect(r.assignments[0]).toEqual(lockedDay('b', 'd', 'a'));
    expect(r.days[0]!.locked).toBe(true);
    expect(r.assignments[1]!.placeIds).toEqual(['c']);
  });

  it('keeps a locked day even when it is late', () => {
    const input = lineInput(places, {
      settings: { days: 2, backBy: 700 },
      previous: [lockedDay('b', 'd', 'a', 'c'), day()],
    });
    const r = plan(input);
    expect(r.assignments[0]!.placeIds).toEqual(['b', 'd', 'a', 'c']);
    expect(r.days[0]!.lateMin).toBeGreaterThan(0);
    expect(r.days[1]!.lateMin).toBe(0);
  });

  it('treats unlocked previous days as a hint only (reshuffles an overfull day)', () => {
    const input = lineInput(places, {
      settings: { days: 2, backBy: 800 },
      previous: [day('a', 'b', 'c', 'd'), day()],
    });
    const r = plan(input);
    expect(r.days.every((d) => d.lateMin === 0)).toBe(true);
    expect(r.leftover).toEqual([]);
    expect(r.assignments[1]!.placeIds.length).toBeGreaterThan(0);
  });
});

describe('rule 8: hold and leftover order', () => {
  it('held places always go to leftover; leftover follows input order', () => {
    const closed = everyDay(H(0, 60));
    const input = lineInput(
      [
        [place('x', { hours: closed }), 1],
        [place('a'), 1],
        [place('y', { hours: closed }), 1],
        [place('b'), 1],
      ],
      { hold: ['a'] },
    );
    const r = plan(input);
    expect(ids(r)).toEqual([['b']]);
    expect(r.leftover).toEqual(['x', 'a', 'y']);
  });
});

describe('rule 9: meal breaks', () => {
  const two = (over: { food?: boolean; meals?: boolean } = {}): PlanInput =>
    lineInput(
      [
        [place('a', { visitMinutes: 180 }), 1.6],
        [place('b', { visitMinutes: 180, category: over.food ? 'food' : 'culture' }), 1.6],
      ],
      { settings: { mealBreaks: over.meals ?? true, backBy: 1320 } },
    );

  it('inserts lunch when the day spans the lunch window, and it consumes time', () => {
    const r = schedule([day('a', 'b')], [], two());
    expect(r.days[0]!.meals).toEqual([{ kind: 'lunch', afterStop: 0, start: 740, durationMin: 60 }]);
    expect(r.days[0]!.stops[1]!.arrive).toBe(800);
    expect(r.days[0]!.back).toBe(1000);
    expect(schedule([day('a', 'b')], [], two({ meals: false })).days[0]!.back).toBe(940);
  });

  it('a food stop in the window counts as the meal', () => {
    const r = schedule([day('a', 'b')], [], two({ food: true }));
    expect(r.days[0]!.meals).toEqual([]);
    expect(r.days[0]!.back).toBe(940);
  });

  it('inserts dinner when the day spans the dinner window', () => {
    const input = lineInput(
      [
        [place('a', { visitMinutes: 240 }), 1.6],
        [place('b'), 1.6],
      ],
      { settings: { mealBreaks: true, leaveTime: 900, backBy: 1380 } },
    );
    const r = schedule([day('a', 'b')], [], input);
    expect(r.days[0]!.meals).toEqual([{ kind: 'dinner', afterStop: 0, start: 1160, durationMin: 75 }]);
    expect(r.days[0]!.back).toBe(1315);
  });

  it('adds no meal when the day does not span a window', () => {
    const input = lineInput([[place('a'), 1.6]], { settings: { mealBreaks: true } });
    expect(schedule([day('a')], [], input).days[0]!.meals).toEqual([]);
  });

  it('plan accounts for meal time when filling a day', () => {
    // Without meals both 180-min stops fit by 16:00; with a lunch break they do not.
    const base = { places: two().places, travel: two().travel, stays: two().stays };
    const noMeal = plan({ ...base, settings: baseSettings({ backBy: 975 }) });
    const meal = plan({ ...base, settings: baseSettings({ backBy: 975, mealBreaks: true }) });
    expect(noMeal.totals.stops).toBe(2);
    expect(meal.totals.stops).toBe(1);
  });
});

describe('rule 10: transport budget', () => {
  const places = (farMust: boolean): [ReturnType<typeof place>, number][] => [
    [place('n'), 0.8],
    [place('f', { mustSee: farMust }), 10], // 24 min drive: 3 + 10 + 12 = 25 each way
  ];

  it('without a budget the far place is visited', () => {
    const r = plan(lineInput(places(false)));
    expect(r.leftover).toEqual([]);
    expect(r.totals.cost).toBeGreaterThan(10);
  });

  it('drops the costly non-must-see outlier to stay within budget', () => {
    const r = plan(lineInput(places(false), { settings: { transportBudget: 10 } }));
    expect(r.leftover).toEqual(['f']);
    expect(r.totals.cost).toBeLessThanOrEqual(10);
    expect(r.totals.overBudget).toBe(false);
  });

  it('never drops a must-see for budget; flags overBudget instead', () => {
    const r = plan(lineInput(places(true), { settings: { transportBudget: 10 } }));
    expect(r.leftover).toEqual([]);
    expect(r.totals.overBudget).toBe(true);
  });

  it('schedule flags overBudget too', () => {
    const input = lineInput(places(false), { settings: { transportBudget: 10 } });
    expect(schedule([day('n', 'f')], [], input).totals.overBudget).toBe(true);
  });
});

describe('rule 11: missing or unreachable places', () => {
  const input = (): PlanInput => {
    const base = lineInput([
      [place('a'), 1],
      [place('iso'), 1],
    ]);
    // "iso" is in the matrix but every pair is Infinity; "ghost" is not in the matrix at all.
    const t = base.travel;
    const k = t.ids.indexOf('iso');
    for (const tbl of [t.walkSec, t.driveSec, t.walkM, t.driveM]) {
      tbl.forEach((row, i) => {
        if (i !== k) {
          row[k] = Infinity;
          tbl[k]![i] = Infinity;
        }
      });
    }
    return { ...base, places: [...base.places, place('ghost')] };
  };

  it('plan puts them in leftover without throwing', () => {
    const r = plan(input());
    expect(ids(r)).toEqual([['a']]);
    expect(r.leftover).toEqual(['iso', 'ghost']);
  });

  it('schedule keeps known places and estimates their legs; unknown ids are dropped', () => {
    const r = schedule([day('ghost', 'a', 'iso', 'unknown-id')], [], input());
    expect(ids(r)).toEqual([['ghost', 'a', 'iso']]);
    expect(r.leftover).toEqual([]);
    for (const st of r.days[0]!.stops) expect(Number.isFinite(st.legIn.durationSec)).toBe(true);
    expect(Number.isFinite(r.days[0]!.legBack.durationSec)).toBe(true);
  });

  it('a locked day keeps places with matrix holes verbatim, timed by estimate', () => {
    const inp = { ...input(), settings: baseSettings({ days: 2 }), previous: [lockedDay('iso', 'a', 'ghost', 'nope'), day()] };
    const r = plan(inp);
    expect(r.assignments[0]).toEqual(lockedDay('iso', 'a', 'ghost'));
    expect(r.days[0]!.stops.every((s) => Number.isFinite(s.legIn.durationSec))).toBe(true);
  });
});

describe('rule 12: edge cases', () => {
  it('0 places', () => {
    const r = plan(lineInput([], { settings: { days: 2 } }));
    expect(r.days).toHaveLength(2);
    expect(r.leftover).toEqual([]);
    expect(r.days[0]!.stops).toEqual([]);
    expect(r.days[0]!.back).toBe(540);
  });

  it('0 stays → empty days, everything leftover', () => {
    const input = { ...lineInput([[place('a'), 1], [place('b'), 2]], { settings: { days: 2 } }), stays: [] };
    const r = plan(input);
    expect(r.days).toHaveLength(2);
    expect(r.days.every((d) => d.stops.length === 0 && d.startStayId === '')).toBe(true);
    expect(r.leftover).toEqual(['a', 'b']);
    expect(schedule([day('a')], [], input).leftover).toEqual(['a', 'b']);
  });

  it('0 days', () => {
    const r = plan(lineInput([[place('a'), 1]], { settings: { days: 0 } }));
    expect(r.days).toEqual([]);
    expect(r.leftover).toEqual(['a']);
  });

  it('more days than places', () => {
    const r = plan(lineInput([[place('a'), 1], [place('b'), 2]], { settings: { days: 5 } }));
    expect(r.days).toHaveLength(5);
    expect(r.leftover).toEqual([]);
    expect(r.assignments.flatMap((a) => a.placeIds).sort()).toEqual(['a', 'b']);
  });

  it('fewer days than previous assignments: surplus places return to the pool', () => {
    const input = lineInput(
      [
        [place('a'), 1],
        [place('b'), 2],
        [place('c'), 1],
        [place('d'), 2],
      ],
      { settings: { days: 2 }, previous: [day('a'), lockedDay('b'), lockedDay('c'), day('d')] },
    );
    const r = plan(input);
    expect(r.assignments).toHaveLength(2);
    expect(r.assignments[1]).toEqual(lockedDay('b'));
    expect(r.leftover).toEqual([]);
    expect(r.assignments[0]!.placeIds.slice().sort()).toEqual(['a', 'c', 'd']);
  });

  it('schedule pads missing days and moves places of surplus days to leftover', () => {
    const input = lineInput([[place('a'), 1], [place('b'), 2]], { settings: { days: 1 } });
    const r = schedule([day('a'), day('b')], [], input);
    expect(ids(r)).toEqual([['a']]);
    expect(r.leftover).toEqual(['b']);
    const r2 = schedule([], ['b'], { ...input, settings: baseSettings({ days: 2 }) });
    expect(ids(r2)).toEqual([[], []]);
    expect(r2.leftover).toEqual(['b', 'a']);
  });
});

describe('tidyDay', () => {
  const input: PlanInput = {
    places: [place('a'), place('b'), place('c'), place('z')],
    stays: [stay('A', 0), stay('B', 1)],
    settings: baseSettings({ days: 3, walkLimitMin: 100 }),
    travel: lineMatrix([
      [stayNodeId('A'), 0],
      [stayNodeId('B'), 4],
      ['a', 1],
      ['b', 2],
      ['c', 3],
      ['z', 5],
    ]),
  };

  it('reorders only the given day by shortest path from start stay to end stay', () => {
    const assignments = [day('z'), day('c', 'a', 'b'), day()];
    const out = tidyDay(1, assignments, input);
    expect(out[1]!.placeIds).toEqual(['a', 'b', 'c']);
    expect(out[0]).toBe(assignments[0]);
    expect(out[2]).toBe(assignments[2]);
    expect(assignments[1]!.placeIds).toEqual(['c', 'a', 'b']); // input not mutated
  });

  it('works on longer days (heuristic path) and keeps the same set', () => {
    const many = Array.from({ length: 10 }, (_, i): [ReturnType<typeof place>, number] => [place(`q${i}`, { visitMinutes: 10 }), ((i * 7) % 10) * 0.4]);
    const inp = lineInput(many, { settings: { walkLimitMin: 100 } });
    const shuffled = many.map(([p]) => p.id);
    const out = tidyDay(0, [day(...shuffled)], inp);
    const xs = out[0]!.placeIds.map((id) => many.find(([p]) => p.id === id)![1]);
    expect(out[0]!.placeIds.slice().sort()).toEqual(shuffled.slice().sort());
    const travel = (order: string[]): number => schedule([day(...order)], [], inp).days[0]!.walkSec;
    expect(travel(out[0]!.placeIds)).toBeLessThanOrEqual(travel(shuffled));
    // On a line the optimum visits positions monotonically out and back: total 2 × max.
    expect(travel(out[0]!.placeIds)).toBe(Math.max(...xs) * 2 * 750);
  });

  it('returns assignments unchanged for an out-of-range day', () => {
    const a = [day('a')];
    expect(tidyDay(5, a, input)).toEqual(a);
  });
});

describe('past-midnight windows', () => {
  it('backBy at or before leaveTime means next day: no absurd lateness, nothing emptied', () => {
    const input = lineInput([[place('a'), 1.6]], { settings: { leaveTime: 600, backBy: 60 } });
    const p = plan(input);
    expect(ids(p)).toEqual([['a']]);
    expect(p.days[0]!.lateMin).toBe(0);
    const r = schedule([day('a')], [], input);
    expect(r.days[0]!.lateMin).toBe(0);
    const eq = schedule([day('a')], [], lineInput([[place('a'), 1.6]], { settings: { leaveTime: 600, backBy: 600 } }));
    expect(eq.days[0]!.lateMin).toBe(0);
  });

  it('a bar open 18:00-02:00 visited at 00:30 has no warning', () => {
    const bar = place('bar', { hours: everyDay(H(1080, 1560)), visitMinutes: 30 });
    const input = lineInput(
      [
        [place('pre', { visitMinutes: 60 }), 0.1],
        [bar, 0.2],
      ],
      { settings: { leaveTime: 1405, backBy: 300, pace: 'packed' } },
    );
    const r = schedule([day('pre', 'bar')], [], input);
    const st = r.days[0]!.stops[1]!;
    expect(st.arrive).toBeGreaterThanOrEqual(1440);
    expect(st.warnings).toEqual([]);
    expect(r.days[0]!.lateMin).toBe(0);
  });
});

describe('empty days are never late', () => {
  it('no stops and no stay change: lateMin 0 even when leave >= backBy', () => {
    const input = lineInput([], { settings: { days: 2, leaveTime: 600, backBy: 600 } });
    const r = schedule([day(), day()], [], input);
    expect(r.days.map((d) => d.lateMin)).toEqual([0, 0]);
  });

  it('a stay-change day with no stops is late only by its real arrival', () => {
    const input = lineInput([], {
      settings: { days: 3, leaveTime: 540, backBy: 545 },
      stays: [stay('h'), stay('k', 1, { coords: { lat: 0, lng: 0.2 } })],
    });
    input.travel = lineMatrix([
      [stayNodeId('h'), 0],
      [stayNodeId('k'), 20],
    ]);
    const r = schedule([day(), day(), day()], [], input);
    expect(r.days[1]!.stops).toEqual([]);
    expect(r.days[1]!.lateMin).toBe(r.days[1]!.back - 545);
    expect(r.days[1]!.lateMin).toBeGreaterThan(0);
    expect(r.days[0]!.lateMin).toBe(0);
    expect(r.days[2]!.lateMin).toBe(0);
  });
});

describe('per-day taxi tariff (multi-country trips)', () => {
  const cheap = { base: 1, perKm: 0.5, perMin: 0, minimum: 2 };
  const dear = { base: 10, perKm: 2, perMin: 0, minimum: 20 };
  // two stays far apart: day 0 starts at A, day 1 starts at B (night 0 spent at A; night 1 from B)
  const input = (over: Partial<PlanInput> = {}): PlanInput => ({
    places: [place('a'), place('b')],
    stays: [stay('A', 0), stay('B', 1)],
    settings: baseSettings({ days: 3, taxi: cheap, walkLimitMin: 1 }),
    travel: lineMatrix([
      [stayNodeId('A'), 0],
      [stayNodeId('B'), 100],
      ['a', 1],
      ['b', 101],
    ]),
    ...over,
  });
  const a = day('a');
  const b = day('b');

  it('is unchanged without taxiByDay', () => {
    const r = schedule([a, day(), b], [], input());
    expect(r.days[0]!.stops[0]!.legIn.cost).toBe(2); // minimum fare of the single tariff
    expect(r.days[2]!.stops[0]!.legIn.cost).toBe(2);
  });

  it('prices each driven leg with the tariff of its own day', () => {
    // night 0 at A: day 0 starts at A, day 1 starts at A (night 0), day 2 starts at B (night 1)
    const r = schedule([a, day(), b], [], input({ taxiByDay: [cheap, cheap, dear] }));
    expect(r.days[0]!.stops[0]!.legIn.cost).toBe(2);
    expect(r.days[0]!.legBack.cost).toBe(2);
    expect(r.days[2]!.stops[0]!.legIn.cost).toBe(20);
    expect(r.days[2]!.cost).toBeGreaterThan(r.days[0]!.cost);
    expect(r.totals.cost).toBeCloseTo(r.days.reduce((s, d) => s + d.cost, 0), 6);
  });

  it('a stay that changes the day prices that day by its start stay', () => {
    const withTariffs = (fromNightB: number, tariffs: TaxiTariff[]) =>
      schedule([a, day(), b], [], input({ stays: [stay('A', 0), stay('B', fromNightB)], taxiByDay: tariffs }));
    // B from night 1: day 2 starts at B -> dear; B from night 2 would start day 3, so day 2 still starts at A
    const early = withTariffs(1, [cheap, cheap, dear]);
    expect(early.days[2]!.startStayId).toBe('B');
    expect(early.days[2]!.stops[0]!.legIn.cost).toBe(20);
    const late = withTariffs(1, [cheap, cheap, cheap]);
    expect(late.days[2]!.stops[0]!.legIn.cost).toBe(2);
  });

  it('days without an entry use settings.taxi; walking stays free', () => {
    const r = schedule([a, day(), b], [], input({ taxiByDay: [cheap] }));
    expect(r.days[2]!.stops[0]!.legIn.cost).toBe(2);
    const w = schedule([a], [], input({ settings: baseSettings({ days: 1, taxi: cheap, walkLimitMin: 600 }), taxiByDay: [dear] }));
    expect(w.totals.cost).toBe(0);
  });

  it('the optimiser and the budget flag use the mixed tariffs', () => {
    const p = plan(input({ settings: baseSettings({ days: 3, taxi: cheap, walkLimitMin: 1, transportBudget: 30 }), taxiByDay: [cheap, cheap, dear] }));
    const sum = p.days.reduce((s, d) => s + d.cost, 0);
    expect(p.totals.cost).toBeCloseTo(sum, 6);
    expect(p.totals.overBudget).toBe(sum > 30);
  });
});
