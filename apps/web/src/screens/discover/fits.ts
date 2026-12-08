import { haversineM, type DayAssignment, type LatLng, type Place, type Stay } from '@detour/shared';
import { legInfo, type LegInfo, type LegSource } from './legs';

export interface Fits {
  fromStay: LegInfo | null;
  nearest: { place: Place; leg: LegInfo } | null;
  /** 0-based day whose route passes closest, with the distance in metres. */
  closestDay: { day: number; m: number } | null;
}

export interface FitsInput {
  id: string;
  at: LatLng;
  stays: readonly Stay[];
  /** Saved places of the trip scope. */
  scope: readonly Place[];
  /** Every place of the trip (to resolve the ids of the days). */
  places: readonly Place[];
  assignments: readonly DayAssignment[];
  walkLimitMin: number;
  leg: LegSource;
}

/** "How it fits your trip": from the stay, nearest saved place, day whose stops are closest. */
export function fitsYourTrip(i: FitsInput): Fits {
  const stay = i.stays[0];
  const fromStay = stay ? legInfo(i.leg, stay.coords, i.at, i.walkLimitMin) : null;

  let nearest: Place | null = null;
  let nd = Infinity;
  for (const p of i.scope) {
    if (p.id === i.id || !p.coords) continue;
    const d = haversineM(p.coords, i.at);
    if (d < nd) {
      nd = d;
      nearest = p;
    }
  }
  const near = nearest?.coords ? { place: nearest, leg: legInfo(i.leg, i.at, nearest.coords, i.walkLimitMin) } : null;

  const byId = new Map(i.places.map((p) => [p.id, p]));
  let best: { day: number; m: number } | null = null;
  i.assignments.forEach((a, day) => {
    for (const id of a.placeIds) {
      const p = byId.get(id);
      if (!p?.coords || p.id === i.id) continue;
      const m = haversineM(p.coords, i.at);
      if (!best || m < best.m) best = { day, m };
    }
  });
  return { fromStay, nearest: near, closestDay: best };
}
