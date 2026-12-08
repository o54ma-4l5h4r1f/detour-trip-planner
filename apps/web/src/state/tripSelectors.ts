import type { Place, PlanResult, Stay } from '@detour/shared';
import { dayView, makeLookup, stayCountry, type DayView, type NodeLookup } from '../engine';
import type { State } from './store';

type TripSel = Pick<State, 'plan' | 'places' | 'stays'>;

export const selectPlan = (s: Pick<State, 'plan'>): PlanResult | null => s.plan;
export const selectTotals = (s: Pick<State, 'plan'>): PlanResult['totals'] | null => s.plan?.totals ?? null;

let memo: { plan: PlanResult; places: Place[]; stays: Stay[]; views: DayView[]; lookup: NodeLookup } | null = null;

const build = (s: TripSel): NonNullable<typeof memo> | null => {
  if (!s.plan) return null;
  if (memo && memo.plan === s.plan && memo.places === s.places && memo.stays === s.stays) return memo;
  const lookup = makeLookup(s.places, s.stays, (st) => stayCountry(st, s.places));
  memo = { plan: s.plan, places: s.places, stays: s.stays, lookup, views: s.plan.days.map((d) => dayView(d, lookup)) };
  return memo;
};

/** Timeline view of every day (referentially stable until the plan, places or stays change). */
export const selectDayViews = (s: TripSel): DayView[] => build(s)?.views ?? EMPTY;
const EMPTY: DayView[] = [];

/** Node lookup (names, cities, countries of places and stays) matching `selectDayViews`. */
export const selectLookup = (s: TripSel): NodeLookup | null => build(s)?.lookup ?? null;

/** 0-based day of a place, -1 when it is in the leftover, null when it is not part of the plan. */
export const planDayOf = (plan: PlanResult | null, id: string): number | null => {
  if (!plan) return null;
  const d = plan.assignments.findIndex((a) => a.placeIds.includes(id));
  if (d >= 0) return d;
  return plan.leftover.includes(id) ? -1 : null;
};

/** Selector factory: `useStore(selectPlaceDay(id))`. */
export const selectPlaceDay =
  (id: string) =>
  (s: Pick<State, 'plan'>): number | null =>
    planDayOf(s.plan, id);
