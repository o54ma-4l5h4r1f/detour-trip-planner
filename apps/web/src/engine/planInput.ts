import { DEFAULT_VISIT_MIN, stayNodeId } from '@detour/shared';
import type { DayAssignment, LatLng, Place, PlanInput, PlannerPlace, Settings, Stay, TaxiTariff, TravelMatrix } from '@detour/shared';

export interface EngineNode {
  id: string;
  coords: LatLng;
}

const usedAsStay = (stays: Stay[]): Set<string> => {
  const ids = new Set<string>();
  for (const s of stays) if (s.placeId) ids.add(s.placeId);
  return ids;
};

/**
 * Places the planner may visit: coordinates known and not currently used as a stay
 * (a saved hotel that became "your stay" is the start/end node, not a stop).
 */
export function toPlannerPlaces(places: Place[], stays: Stay[] = []): PlannerPlace[] {
  const asStay = usedAsStay(stays);
  const out: PlannerPlace[] = [];
  const seen = new Set<string>();
  for (const p of places) {
    if (!p.coords || seen.has(p.id)) continue;
    if (asStay.has(p.id)) continue;
    seen.add(p.id);
    const pp: PlannerPlace = {
      id: p.id,
      coords: p.coords,
      category: p.category,
      mustSee: p.mustSee,
      visitMinutes: p.visitMinutes ?? DEFAULT_VISIT_MIN[p.category],
    };
    if (p.hours !== undefined) pp.hours = p.hours;
    out.push(pp);
  }
  return out;
}

/** Travel-matrix nodes in planner order: places first, then stays under their node id. */
export function nodesFor(places: Place[], stays: Stay[]): EngineNode[] {
  const nodes: EngineNode[] = toPlannerPlaces(places, stays).map((p) => ({ id: p.id, coords: p.coords }));
  const seen = new Set<string>();
  for (const s of stays) {
    if (seen.has(s.id)) continue;
    seen.add(s.id);
    nodes.push({ id: stayNodeId(s.id), coords: s.coords });
  }
  return nodes;
}

export interface BuildPlanInputArgs {
  places: Place[];
  stays: Stay[];
  settings: Settings;
  travel: TravelMatrix;
  previous?: DayAssignment[];
  dwellOverrides?: Record<string, number>;
  hold?: string[];
  taxiByDay?: TaxiTariff[];
}

export function buildPlanInput(a: BuildPlanInputArgs): PlanInput {
  const input: PlanInput = {
    places: toPlannerPlaces(a.places, a.stays),
    stays: a.stays,
    settings: a.settings,
    travel: a.travel,
  };
  if (a.previous) input.previous = a.previous;
  if (a.dwellOverrides) input.dwellOverrides = a.dwellOverrides;
  if (a.hold && a.hold.length) input.hold = a.hold;
  if (a.taxiByDay) input.taxiByDay = a.taxiByDay;
  return input;
}
