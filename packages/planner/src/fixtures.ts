/** Test fixtures (not exported from the package entry point). */
import { stayNodeId } from '@detour/shared';
import type {
  HoursInterval,
  PlanInput,
  PlannerPlace,
  Settings,
  Stay,
  TravelMatrix,
  WeeklyHours,
} from '@detour/shared';
import { straightLineMatrix } from './matrix';

export const baseSettings = (over: Partial<Settings> = {}): Settings => ({
  days: 1,
  startDate: '2026-06-01', // a Monday
  leaveTime: 540, // 09:00
  backBy: 1200, // 20:00
  walkLimitMin: 20,
  pace: 'balanced',
  mealBreaks: false,
  transportBudget: null,
  currency: 'EUR',
  taxi: { base: 3, perKm: 1, perMin: 0.5, minimum: 8 },
  ...over,
});

export const place = (id: string, over: Partial<PlannerPlace> = {}): PlannerPlace => ({
  id,
  coords: { lat: 0, lng: 0 },
  category: 'culture',
  mustSee: false,
  visitMinutes: 60,
  ...over,
});

export const stay = (id: string, fromNight = 0, over: Partial<Stay> = {}): Stay => ({
  id,
  name: id,
  coords: { lat: 0, lng: 0 },
  fromNight,
  ...over,
});

/**
 * Nodes on a line, positions in km. Walking 12.5 min/km (4.8 km/h);
 * driving 4 min overhead + 2 min/km. Ids starting with "stay " are not used: pass stayNodeId ids.
 */
export function lineMatrix(nodes: [string, number][]): TravelMatrix {
  const mk = (f: (a: number, b: number) => number): number[][] =>
    nodes.map(([, a], i) => nodes.map(([, b], j) => (i === j ? 0 : f(a, b))));
  return {
    ids: nodes.map(([id]) => id),
    walkSec: mk((a, b) => Math.round(Math.abs(a - b) * 12.5 * 60)),
    driveSec: mk((a, b) => Math.round((4 + Math.abs(a - b) * 2) * 60)),
    walkM: mk((a, b) => Math.round(Math.abs(a - b) * 1000)),
    driveM: mk((a, b) => Math.round(Math.abs(a - b) * 1000)),
  };
}

export const H = (open: number, close: number): HoursInterval => ({ open, close });

/** Same intervals every weekday. */
export const everyDay = (...ivs: HoursInterval[]): WeeklyHours =>
  [ivs, ivs, ivs, ivs, ivs, ivs, ivs] as WeeklyHours;

/** Line-based single-stay input: stay "h" at 0 km. */
export function lineInput(
  places: [PlannerPlace, number][],
  over: Omit<Partial<PlanInput>, 'settings'> & { settings?: Partial<Settings> } = {},
): PlanInput {
  const { settings, ...rest } = over;
  return {
    places: places.map(([p]) => p),
    stays: [stay('h')],
    settings: baseSettings(settings),
    travel: lineMatrix([[stayNodeId('h'), 0], ...places.map(([p, x]): [string, number] => [p.id, x])]),
    ...rest,
  };
}

/** Deterministic LCG (Numerical Recipes constants). */
export function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const CATS = ['food', 'cafe', 'viewpoint', 'nature', 'culture', 'shopping', 'activity'] as const;

/** Random city trip: places spread ~±spreadDeg around a centre, two stays, random hours. */
export function randomInput(
  seed: number,
  nPlaces: number,
  days: number,
  opts: {
    spreadDeg?: number;
    budget?: number | null;
    meals?: boolean;
    stays?: number;
    mustRatio?: number;
  } = {},
): PlanInput {
  const rnd = lcg(seed);
  const spread = opts.spreadDeg ?? 0.08;
  const c = { lat: 48.85, lng: 2.35 };
  const places: PlannerPlace[] = [];
  for (let i = 0; i < nPlaces; i++) {
    const cat = CATS[Math.floor(rnd() * CATS.length)]!;
    const r = rnd();
    let hours: WeeklyHours | null | undefined;
    if (r < 0.3) hours = undefined;
    else if (r < 0.4) hours = null;
    else {
      const open = 8 * 60 + Math.floor(rnd() * 5) * 60;
      const close = open + 6 * 60 + Math.floor(rnd() * 8) * 60;
      const closedWd = Math.floor(rnd() * 9); // 7,8 = open every day
      hours = Array.from({ length: 7 }, (_, wd) =>
        wd === closedWd ? [] : [{ open, close }],
      ) as WeeklyHours;
    }
    places.push({
      id: `p${i}`,
      coords: { lat: c.lat + (rnd() - 0.5) * 2 * spread, lng: c.lng + (rnd() - 0.5) * 2 * spread },
      category: cat,
      mustSee: rnd() < (opts.mustRatio ?? 0.2),
      visitMinutes: 30 + Math.floor(rnd() * 7) * 15,
      hours,
    });
  }
  const nStays = opts.stays ?? 2;
  const stays: Stay[] = [];
  for (let s = 0; s < nStays; s++) {
    stays.push({
      id: `s${s}`,
      name: `Stay ${s}`,
      coords: { lat: c.lat + (rnd() - 0.5) * spread, lng: c.lng + (rnd() - 0.5) * spread },
      fromNight: s === 0 ? 0 : Math.floor((days * s) / nStays),
    });
  }
  const travel = straightLineMatrix([
    ...stays.map((s) => ({ id: stayNodeId(s.id), coords: s.coords })),
    ...places.map((p) => ({ id: p.id, coords: p.coords })),
  ]);
  return {
    places,
    stays,
    settings: baseSettings({
      days,
      mealBreaks: opts.meals ?? true,
      transportBudget: opts.budget ?? null,
    }),
    travel,
  };
}
