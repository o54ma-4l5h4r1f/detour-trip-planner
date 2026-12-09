import type { KeyValueCache, RoutingProvider, WeatherProvider } from '@detour/providers';
import { plan, schedule, tidyDay } from '@detour/planner';
import type { DayAssignment, Place, PlanResult, ScheduleInput, Settings, Stay, TaxiTariff, TravelMatrix } from '@detour/shared';
import { buildPlanInput, nodesFor } from './planInput';
import type { EngineNode } from './planInput';
import { addToLeftover, movePlace, nudge, removePlace, resizeDays, setLocked } from './moves';
import type { Arrangement } from './moves';
import { RouteGeometryStore } from './routes';
import { isAbortError, legsOfPlan, TravelStore } from './travel';
import type { PlanLeg } from './travel';
import { WeatherStore } from './weather';
import { plannerTariff } from './cost';

/** Plain data the store embeds; the engine never mutates it. */
export interface TripState {
  places: Place[];
  stays: Stay[];
  settings: Settings;
  assignments: DayAssignment[];
  leftover: string[];
  /** Manual dwell overrides (minutes), by place id. */
  dwellOverrides: Record<string, number>;
  /** Place ids that must stay in the leftover (e.g. just added from Discover). */
  hold: string[];
  /** Taxi tariff per trip day (the country of that day's start stay); absent = `settings.taxi` everywhere. */
  taxiByDay?: TaxiTariff[];
}

export interface FxSource {
  rates(base: string): Promise<{ base: string; rates: Record<string, number> }>;
}

export interface TripEngineDeps {
  routing: RoutingProvider;
  weather: WeatherProvider;
  fx: FxSource;
  cache?: KeyValueCache;
  /** Injected clock (ms); only used for back-off / cool-down bookkeeping. */
  now?: () => number;
  /** Test hooks for the travel store. */
  travel?: { maxNodes?: number; retries?: number; backoffMs?: number; cooldownMs?: number; sleep?: (ms: number) => Promise<void> };
}

export type EngineUpdate = 'matrix';

const scheduleInput = (s: TripState, travel: TravelMatrix): ScheduleInput => {
  const { previous: _p, hold: _h, ...rest } = buildPlanInput({
    places: s.places,
    stays: s.stays,
    settings: s.settings,
    travel,
    dwellOverrides: s.dwellOverrides,
    ...(s.taxiByDay ? { taxiByDay: s.taxiByDay } : {}),
  });
  return rest;
};

export function createTripEngine(deps: TripEngineDeps) {
  const now = deps.now ?? Date.now;
  const travel = new TravelStore({
    routing: deps.routing,
    now,
    ...(deps.cache ? { cache: deps.cache } : {}),
    ...(deps.travel ?? {}),
  });
  const routes = new RouteGeometryStore({ routing: deps.routing, now, ...(deps.cache ? { cache: deps.cache } : {}) });
  const weather = new WeatherStore({ weather: deps.weather, ...(deps.cache ? { cache: deps.cache } : {}) });

  const nodes = (s: TripState): EngineNode[] => nodesFor(s.places, s.stays);
  /** Best matrix available right now: estimates with every real cell we hold. */
  const matrix = (s: TripState): TravelMatrix => travel.best(nodes(s));

  /**
   * Synchronous full plan. Locked days in `state.assignments` are kept verbatim, `hold` ids stay in
   * the leftover. A place that is new to the state AND held (just added) is not planned; existing
   * unlocked days are re-optimised only as far as the planner does with the same inputs.
   */
  function replan(s: TripState): PlanResult {
    const known = new Set([...s.assignments.flatMap((d) => d.placeIds), ...s.leftover]);
    const held = new Set(s.hold);
    const planable = new Set(nodes(s).map((n) => n.id));
    const fresh = [...planable].filter((id) => !known.has(id) && !id.startsWith('stay:'));
    const tm = matrix(s);
    // Only held additions are new and the day count is unchanged: manual order is the user's, so
    // just time it again (existing days stay identical) instead of re-optimising.
    if (s.assignments.length === s.settings.days && s.assignments.length > 0 && fresh.length > 0 && fresh.every((id) => held.has(id))) {
      return schedule(s.assignments, [...s.leftover, ...fresh], scheduleInput(s, tm));
    }
    return plan(buildPlanInput({ places: s.places, stays: s.stays, settings: s.settings, travel: tm, previous: s.assignments, dwellOverrides: s.dwellOverrides, hold: s.hold, ...(s.taxiByDay ? { taxiByDay: s.taxiByDay } : {}) }));
  }

  /** Manual moves: time the given order without reordering. */
  function reschedule(s: TripState, assignments: DayAssignment[], leftover: string[]): PlanResult {
    return schedule(assignments, leftover, scheduleInput(s, matrix(s)));
  }

  /** Reorder one day for the shortest path, then time everything. */
  function tidy(s: TripState, dayIndex: number): PlanResult {
    const si = scheduleInput(s, matrix(s));
    return schedule(tidyDay(dayIndex, s.assignments, si), s.leftover, si);
  }

  /**
   * Fetch real travel times in the background. `onUpdate('matrix')` fires once when new real
   * cells arrived, so the UI can re-plan (setup screens) or only reschedule (after manual edits).
   * Returns an abort function; abort cancels what is still queued and drops waiting requests.
   */
  function refineTravel(s: TripState, onUpdate: (kind: EngineUpdate) => void, legs?: () => PlanLeg[]): () => void {
    const ac = new AbortController();
    // Proportional refinement (the plan's own legs first, then near neighbours) when the router can
    // time listed pairs; otherwise the whole grid.
    const run =
      legs && deps.routing.pairs
        ? travel.refinePlan(nodes(s), {
            legs,
            walkLimitMin: s.settings.walkLimitMin,
            signal: ac.signal,
            onBatch: () => {
              if (!ac.signal.aborted) onUpdate('matrix');
            },
          })
        : travel.refine(nodes(s), ac.signal);
    run.then(
      (r) => {
        if (!ac.signal.aborted && r.added > 0 && !(legs && deps.routing.pairs)) onUpdate('matrix');
      },
      (e: unknown) => {
        if (!isAbortError(e)) {
          /* silent: estimates stay in place */
        }
      },
    );
    return () => ac.abort();
  }

  /** Taxi tariff of the first stay's country in the user's currency (live FX when reachable). */
  async function resolveTaxi(s: Pick<TripState, 'places' | 'stays'>, currency: string): Promise<TaxiTariff> {
    let rates: Record<string, number> | undefined;
    try {
      rates = (await deps.fx.rates(currency)).rates;
    } catch {
      rates = undefined; // static approximations are used
    }
    const t = plannerTariff(s.stays, s.places, currency, rates);
    return { base: t.base, perKm: t.perKm, perMin: t.perMin, minimum: t.minimum };
  }

  const arr = (s: { assignments: DayAssignment[]; leftover: string[] }): Arrangement => ({ assignments: s.assignments, leftover: s.leftover });

  return {
    replan,
    reschedule,
    tidy,
    refineTravel,
    /** Are the legs of this plan real road times (all), some of them, or estimates? */
    travelState: (plan: PlanResult | null) => travel.legsState(legsOfPlan(plan)),
    resolveTaxi,
    /** Synchronous best-known matrix for the state's nodes. */
    matrix,
    travel,
    routes,
    weather,
    // pure move helpers (state-less)
    movePlace,
    nudge,
    removePlace,
    addToLeftover,
    setLocked,
    resizeDays,
    arrangement: arr,
  };
}

export type TripEngine = ReturnType<typeof createTripEngine>;
