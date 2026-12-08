import { haversineM, stayNodeId } from '@detour/shared';
import type { Category, Place, Settings, Stay, TravelMatrix } from '@detour/shared';
import type { RoutingNode, RoutingProvider } from '@detour/providers';

export const settings = (over: Partial<Settings> = {}): Settings => ({
  days: 2,
  startDate: '2030-03-04',
  leaveTime: 540,
  backBy: 1230,
  walkLimitMin: 20,
  pace: 'balanced',
  mealBreaks: true,
  transportBudget: null,
  currency: 'USD',
  taxi: { base: 2, perKm: 1, perMin: 0.2, minimum: 4 },
  ...over,
});

export const place = (id: string, lat: number, lng: number, over: Partial<Place> = {}): Place => ({
  id,
  name: `Place ${id}`,
  coords: { lat, lng },
  coordsSource: 'export',
  mapsUrl: `https://example.invalid/${id}`,
  category: 'culture' as Category,
  categorySource: 'guess',
  mustSee: false,
  source: 'import',
  ...over,
});

export const stay = (id: string, lat: number, lng: number, fromNight = 0): Stay => ({
  id,
  name: `Stay ${id}`,
  coords: { lat, lng },
  fromNight,
});

/** A small synthetic neighbourhood: n places on a grid ~600 m apart. */
export const grid = (n: number, prefix = 'p'): Place[] =>
  Array.from({ length: n }, (_, i) => place(`${prefix}${i}`, 40 + (i % 4) * 0.006, 10 + Math.floor(i / 4) * 0.008));

export interface FakeRouting extends RoutingProvider {
  calls: RoutingNode[][];
  routeCalls: number;
}

/** Deterministic fake router: walk = 1.2x, drive = 0.7x of a haversine-based time, so cells differ from estimates. */
export function fakeRouting(opts: { fail?: () => Error | null; delayMs?: number } = {}): FakeRouting {
  const calls: RoutingNode[][] = [];
  const f: FakeRouting = {
    calls,
    routeCalls: 0,
    async matrix(nodes) {
      calls.push(nodes);
      const err = opts.fail?.();
      if (err) throw err;
      if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
      const n = nodes.length;
      const mk = (fn: (i: number, j: number) => number): number[][] =>
        Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 0 : fn(i, j))));
      const d = (i: number, j: number): number => haversineM(nodes[i]!, nodes[j]!);
      const m: TravelMatrix = {
        ids: nodes.map((x) => x.id),
        walkSec: mk((i, j) => Math.round(d(i, j) / 1.1)),
        driveSec: mk((i, j) => Math.round(d(i, j) / 8) + 60),
        walkM: mk((i, j) => Math.round(d(i, j) * 1.2)),
        driveM: mk((i, j) => Math.round(d(i, j) * 1.25)),
      };
      return m;
    },
    async route(_mode, points) {
      f.routeCalls++;
      return {
        durationSec: 100,
        distanceM: 500,
        geometry: [points[0]!, [points[0]![0] + 0.0001, points[0]![1] + 0.0001], [points[0]![0] + 0.0002, points[0]![1] + 0.0003], points[1]!],
        legs: [],
      };
    },
  };
  return f;
}

export const sn = stayNodeId;
