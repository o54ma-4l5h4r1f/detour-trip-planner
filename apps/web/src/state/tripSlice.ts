import { haversineM, type DayAssignment, type LatLng, type Place, type PlanResult, type Settings, type Stay, type TaxiTariff } from '@detour/shared';
import { clampStays, defaultSettings, defaultStay } from '../engine/defaults';
import { plannerTariff, taxiByDayFor } from '../engine/cost';
import { legsOfPlan } from '../engine/planLegs';
import type { TripState } from '../engine/engine';
import { getEngine, knownRates } from './engine';
import { selectScope, type SelectionState } from './selectors';
import type { State } from './store';
import { fitWindow } from '../lib/format';
import { BUSY_WINDOW_MS, userBusy } from './interaction';
import { setFocusIntent } from './focusIntent';
import { recordAction, useHistory, type HistoryEntry, type UserSnapshot } from './history';

export type PlanView = 'all' | 'board' | number;

/** Stay-placement mode. `index` null = add a stay, number = move that stay; `origin` lets Esc undo keyboard nudges. */
export interface PickState {
  index: number | null;
  origin?: Stay;
}

/** Trip data that is persisted (session only). */
export interface TripFields {
  stays: Stay[];
  settings: Settings;
  assignments: DayAssignment[];
  leftover: string[];
  dwellOverrides: Record<string, number>;
  hold: string[];
  /** Ids of the places the current plan was made for; a change resets stays and locks. */
  scopeKey: string;
  /** Manual edits since the last automatic plan: background refinement then only reschedules. */
  manualEdits: boolean;
}

/** Trip state that is derived or transient (never persisted). */
export interface TripUi {
  plan: PlanResult | null;
  planView: PlanView;
  pick: PickState | null;
  /** Every travel time of the current plan is a real road time (else straight-line estimates). */
  travelReal: boolean;
  /** Some, but not every, leg of the current plan is a real road time. */
  travelPartial: boolean;
  /** Polite live-region text for stay moves. */
  announce: string;
  /** Bumped when real road times re-planned the days by themselves (0 = none yet): drives the announcement and the plan note. */
  travelNote: number;
  /** The `travelNote` value whose plan note the user dismissed (or that faded): the note shows while travelNote is above it. */
  travelNoteSeen: number;
}

export interface TripActions {
  /** Hide the "plan updated with real road times" note (up to the current travelNote). */
  dismissTravelNote(): void;
  ensureTrip(): void;
  /** Recompute the plan from persisted fields (after hydrate); keeps manual order. */
  recomputePlan(): void;
  setDays(n: number): void;
  setStartDate(date: string): void;
  setLeaveTime(min: number): void;
  setBackBy(min: number): void;
  setWalkLimit(min: number): void;
  setPace(p: Settings['pace']): void;
  setMealBreaks(on: boolean): void;
  setBudget(v: number | null): void;
  // stays
  startPick(index: number | null): void;
  cancelPick(): void;
  confirmPick(): void;
  /** Place a stay at a pin / map point using the current pick mode (add or move). */
  placeStay(spec: { name: string; coords: LatLng; placeId?: string }): void;
  /** Popup "Stay here": the active pick, else replaces the first stay. */
  stayHere(placeId: string): void;
  moveStayTo(index: number, coords: LatLng): void;
  removeStay(index: number): void;
  setStayFromNight(index: number, night: number): void;
  // manual edits (never replan)
  movePlaceTo(id: string, day: number, beforeId?: string): void;
  nudgePlace(id: string, dir: 1 | -1): void;
  setDwell(id: string, minutes: number): void;
  toggleLock(day: number): void;
  tidyDay(day: number): void;
  /** Explicit automatic re-plan (locked days are kept). */
  replanNow(): void;
  addDiscovered(place: Place): void;
  removeDiscovered(id: string): void;
  setPlanView(v: PlanView): void;
  /** Undo / redo the last manual edit of the arrangement or settings (state/history.ts). */
  undo(): void;
  redo(): void;
}

const NOW = (): Date => new Date();
const locale = (): string | undefined => (typeof navigator === 'undefined' ? undefined : navigator.language);

export const emptyTrip = (): TripFields & TripUi => ({
  stays: [],
  settings: defaultSettings(NOW(), locale()),
  assignments: [],
  leftover: [],
  dwellOverrides: {},
  hold: [],
  scopeKey: '',
  manualEdits: false,
  plan: null,
  planView: 'all',
  pick: null,
  travelReal: false,
  travelPartial: false,
  announce: '',
  travelNote: 0,
  travelNoteSeen: 0,
});

type TripMembers = Partial<Pick<TripFields, 'assignments' | 'leftover'>>;

/** Ids the trip currently holds: in a day or in "didn't fit". */
const idsInTrip = (s: TripMembers): Set<string> => new Set([...(s.assignments ?? []).flatMap((a) => a.placeIds), ...(s.leftover ?? [])]);

/** Mapped, non-hotel places of the selection. */
const scopedTripPlaces = (s: SelectionState): Place[] => selectScope(s).filter((p) => p.coords && p.category !== 'stay');

/**
 * Places the trip plans: the selection, with coordinates, minus hotels (they are stops' neighbours, not stops) - plus
 * every place already in the trip, so a place whose type changed under an active type filter stays where it is.
 * (Leaving the trip takes an explicit selection change: see reconcileScope.)
 */
export const tripPlaces = (s: SelectionState & TripMembers): Place[] => {
  const held = idsInTrip(s);
  if (held.size === 0) return scopedTripPlaces(s);
  const inScope = new Set(scopedTripPlaces(s).map((p) => p.id));
  return s.places.filter((p) => p.coords && p.category !== 'stay' && (inScope.has(p.id) || held.has(p.id)));
};

/** What the user picked: country, city and type flags (not which places that happens to include). */
const selectionSig = (s: SelectionState): string => {
  const on = (m: Record<string, boolean | undefined>): string => Object.keys(m).filter((k) => m[k]).sort().join(',');
  return `${on(s.countries)};${on(s.cities)};${on(s.cats)};${on(s.lists ?? {})}`;
};
const SIG_SEP = '#';
export const scopeKeyOf = (s: SelectionState): string => `${selectionSig(s)}${SIG_SEP}${selectScope(s).map((p) => p.id).join()}`;

/**
 * The trip arrangement for a changed scope, keeping what is still valid.
 * - same selection flags (a place only changed type, or arrived/left through enrichment): nothing leaves the trip;
 *   new members of the scope go to "didn't fit";
 * - explicit selection change: places that left the scope are removed from their day, new ones go to "didn't fit",
 *   everything else (order, locks, stays) is kept.
 */
export function reconcileScope(
  s: SelectionState & Pick<TripFields, 'assignments' | 'leftover' | 'scopeKey'>,
): { assignments: DayAssignment[]; leftover: string[]; added: string[] } {
  const e = getEngine();
  let arr = { assignments: s.assignments, leftover: s.leftover };
  const soft = s.scopeKey.startsWith(`${selectionSig(s)}${SIG_SEP}`);
  const scope = new Set(scopedTripPlaces(s).map((p) => p.id));
  const exists = new Set(s.places.filter((p) => p.coords && p.category !== 'stay').map((p) => p.id));
  const held = idsInTrip(s);
  for (const id of held) if (!exists.has(id) || (!soft && !scope.has(id))) arr = e.removePlace(arr, id);
  const added = [...scope].filter((id) => !held.has(id));
  for (const id of added) arr = e.addToLeftover(arr, id);
  return { ...arr, added };
}

/** Per-day taxi tariffs (static / cached rates: never blocks); absent when one tariff covers the whole trip. */
const taxiDays = (stays: Stay[], settings: Settings, places: Place[]): { taxiByDay?: TaxiTariff[] } => {
  const t = taxiByDayFor(stays, settings.days, places, settings.currency, knownRates(settings.currency));
  return t ? { taxiByDay: t } : {};
};

export const tripStateOf = (s: State): TripState => ({
  ...taxiDays(s.stays, s.settings, s.places),
  places: tripPlaces(s),
  stays: s.stays,
  settings: s.settings,
  assignments: s.assignments,
  leftover: s.leftover,
  dwellOverrides: s.dwellOverrides,
  hold: s.hold,
});

type SetFn = (p: Partial<State>) => void;
type GetFn = () => State;

const OFF_TRIP_STEPS = new Set(['import', 'explore']);
const REAL_STEPS = new Set(['discover', 'setup', 'plan']);

// ───────── background travel refinement (module state: one refinement at a time) ─────────

let abortRefine: (() => void) | null = null;
let refineKey = '';
let ratesAsked = new Set<string>();
let refineAt = 0;

/** Stop background work and forget what was requested (store reset, tests). */
export function resetTripRuntime(): void {
  abortRefine?.();
  abortRefine = null;
  clearTimeout(deferTimer);
  refineKey = '';
  ratesAsked = new Set();
}

const sameTaxi = (a: Settings['taxi'], b: Settings['taxi']): boolean =>
  a.base === b.base && a.perKm === b.perKm && a.perMin === b.perMin && a.minimum === b.minimum;

/** Settings with the taxi tariff of the first stay's country, in the user's currency (static/cached rates: never blocks). */
function priced(settings: Settings, stays: Stay[], places: Place[]): Settings {
  const t = plannerTariff(stays, places, settings.currency, knownRates(settings.currency));
  const taxi = { base: t.base, perKm: t.perKm, perMin: t.perMin, minimum: t.minimum };
  return sameTaxi(taxi, settings.taxi) ? settings : { ...settings, taxi };
}

/** Truthful travel indicator: "real" only when every leg shown in `plan` is a real road time. */
const travelFlags = (plan: PlanResult | null): { travelReal: boolean; travelPartial: boolean } => {
  const st = getEngine().travelState(plan);
  return { travelReal: st === 'real', travelPartial: st === 'partial' };
};

/** Live FX once per session and currency; when they arrive the tariff is refreshed and costs re-timed. */
function askRates(set: SetFn, get: GetFn): void {
  const s = get();
  const cur = s.settings.currency;
  if (ratesAsked.has(cur) || s.stays.length === 0) return;
  ratesAsked.add(cur);
  const ts = tripStateOf(s);
  void getEngine()
    .resolveTaxi({ places: s.places, stays: ts.stays }, cur)
    .then((taxi) => {
      const now = get();
      if (now.stays.length === 0) return;
      // live rates also change the other countries' tariffs (taxiByDay), so the plan is re-timed either way
      if (!sameTaxi(taxi, now.settings.taxi)) set({ settings: { ...now.settings, taxi } });
      reschedule(set, get);
    })
    .catch(() => undefined);
}

function startRefine(set: SetFn, get: GetFn, force = false): void {
  const s = get();
  if (!REAL_STEPS.has(s.step) || s.stays.length === 0) return;
  const ts = tripStateOf(s);
  const key = `${ts.places.map((p) => p.id).join()}|${ts.stays.map((x) => `${x.coords.lat},${x.coords.lng}`).join(';')}`;
  if (!force && key === refineKey && abortRefine) return;
  abortRefine?.();
  refineKey = key;
  refineAt = Date.now();
  abortRefine = getEngine().refineTravel(ts, () => {
    const cur = get();
    if (!cur.stays.length) return;
    if (cur.manualEdits) reschedule(set, get); // the user's own order: time it again, never reorder (late is flagged)
    else onBetterTravel(set, get);
    set(travelFlags(get().plan));
  }, () => legsOfPlan(get().plan));
}

/**
 * Better travel times arrived and the user has not edited the plan: when timing the same order with them would leave an
 * unlocked day late, re-plan (on whatever step the user is on) so an automatically planned day is never late because of
 * the estimates it was built on. The decision is on the resulting timed plan (not on how far one batch moved a leg: many
 * small shifts add up), at most one re-plan per data batch; when no unlocked day is late the order is kept and only
 * re-timed (no reshuffling for its own sake). Locked days are kept verbatim.
 */
let deferTimer: ReturnType<typeof setTimeout> | undefined;
function onBetterTravel(set: SetFn, get: GetFn): void {
  const before = get();
  const timed = getEngine().reschedule(tripStateOf(before), before.assignments, before.leftover);
  const late = timed.days.some((d) => d.lateMin > 0 && !d.locked);
  if (!late) return reschedule(set, get);
  // never reorder under the user's hands: re-time only now, re-plan once it is quiet (and still unedited)
  if (userBusy()) {
    reschedule(set, get);
    clearTimeout(deferTimer);
    deferTimer = setTimeout(() => {
      const c = get();
      if (c.stays.length > 0 && !c.manualEdits) onBetterTravel(set, get);
    }, BUSY_WINDOW_MS + 100);
    return;
  }
  const focus = rememberFocus();
  const order = JSON.stringify(before.assignments.map((a) => a.placeIds)) + JSON.stringify(before.leftover);
  runReplan(set, get, {});
  const now = get();
  if (JSON.stringify(now.assignments.map((a) => a.placeIds)) + JSON.stringify(now.leftover) !== order) {
    set({ travelNote: now.travelNote + 1, announce: 'Plan updated with real road times' });
    restoreFocus(focus);
  }
}

/** The plan control that has focus (a place's control), so it can be given back after a re-plan reordered the rows. */
type FocusMemo = { pid: string; ctl: string | null; region: '#board' | '#panel' };
function rememberFocus(): FocusMemo | null {
  if (typeof document === 'undefined') return null;
  const el = document.activeElement as HTMLElement | null;
  const row = el?.closest?.<HTMLElement>('[data-pid]');
  const region = el?.closest?.('#board') ? '#board' : el?.closest?.('#panel') ? '#panel' : null;
  return row?.dataset.pid && region ? { pid: row.dataset.pid, ctl: el?.dataset.ctl ?? null, region } : null;
}
/** Keep the control that had focus: the plan re-ordered its rows, so the focus intent follows the place (state/focusIntent). */
function restoreFocus(f: FocusMemo | null): void {
  if (f) setFocusIntent(f.region, f.pid, f.ctl ? [f.ctl, 'move'] : [], '[data-focus-heading]');
}

// ───────── planning ─────────

/** Automatic plan from the current (or patched) trip fields; the plan is available synchronously. */
function runReplan(set: SetFn, get: GetFn, patch: Partial<TripFields>): void {
  const cur = get();
  const days = (patch.settings ?? cur.settings).days;
  const stays = clampStays(patch.stays ?? cur.stays, days);
  const places = tripPlaces({ ...cur, assignments: patch.assignments ?? cur.assignments, leftover: patch.leftover ?? cur.leftover });
  const hold = patch.hold ?? cur.hold;
  const settings = priced(patch.settings ?? cur.settings, stays, cur.places);
  if (!stays.length) {
    set({ ...patch, stays, settings, plan: null, assignments: [], leftover: [], hold: [], manualEdits: false });
    return;
  }
  const ts: TripState = {
    places,
    stays,
    settings,
    assignments: patch.assignments ?? cur.assignments,
    leftover: patch.leftover ?? cur.leftover,
    dwellOverrides: patch.dwellOverrides ?? cur.dwellOverrides,
    hold,
    ...taxiDays(stays, settings, cur.places),
  };
  const plan = getEngine().replan(ts);
  set({
    ...patch,
    stays,
    settings,
    dwellOverrides: ts.dwellOverrides,
    plan,
    assignments: plan.assignments,
    leftover: plan.leftover,
    // held places stay held while they are in "didn't fit"; a place that was moved into a day is free
    hold: hold.filter((id) => plan.leftover.includes(id)),
    manualEdits: false,
    ...travelFlags(plan),
  });
  startRefine(set, get);
  askRates(set, get);
}

/** Time the current order again (no re-ordering): background travel refinement, FX arrival, locks. */
function reschedule(set: SetFn, get: GetFn, manual = false, arrangement?: { assignments: DayAssignment[]; leftover: string[] }): void {
  const cur = get();
  if (!cur.stays.length) return;
  const ts = tripStateOf(cur);
  const a = arrangement ?? { assignments: cur.assignments, leftover: cur.leftover };
  const plan = getEngine().reschedule(ts, a.assignments, a.leftover);
  set({
    plan,
    assignments: plan.assignments,
    leftover: plan.leftover,
    hold: cur.hold.filter((id) => plan.leftover.includes(id)),
    ...(manual ? { manualEdits: true } : {}),
    ...travelFlags(plan),
  });
}

const arrOf = (s: State): { assignments: DayAssignment[]; leftover: string[] } => ({ assignments: s.assignments, leftover: s.leftover });

const nightsFree = (stays: Stay[], days: number, want: number): number | null => {
  const last = days - 2;
  const taken = new Set(stays.map((s) => s.fromNight));
  for (let n = Math.min(want, last); n >= 1; n--) if (!taken.has(n)) return n;
  for (let n = want + 1; n <= last; n++) if (!taken.has(n)) return n;
  return null;
};

const fmtLL = (c: LatLng): string => `${c.lat.toFixed(5)}, ${c.lng.toFixed(5)}`;

const placeStayLabel = (s: State, name: string): string =>
  s.pick?.index != null && s.stays[s.pick.index] ? `move stay ${s.pick.index + 1} to ${name}` : s.stays.length && s.scopeKey === scopeKeyOf(s) ? `add a stay at ${name}` : `set the stay to ${name}`;

const dayWord = (day: number): string => (day < 0 ? 'Later' : `Day ${day + 1}`);

/** Put a snapshot of the user-owned trip state back: unknown places are dropped, timing is derived again. */
function applySnapshot(set: SetFn, get: GetFn, snap: UserSnapshot): void {
  const s = get();
  const keyBefore = s.scopeKey === scopeKeyOf(s);
  // places: Discover additions, must-see flags and type overrides as they were; everything else (enrichment) stays
  const added = new Map(snap.added.map((p) => [p.id, p]));
  let places = s.places.filter((p) => p.source !== 'discover' || added.has(p.id));
  const have = new Set(places.map((p) => p.id));
  places = [...places, ...snap.added.filter((p) => !have.has(p.id))];
  places = places.map((p) => {
    const e = snap.placeEdits[p.id];
    if (!e) return p;
    return p.mustSee === e.mustSee && p.category === e.category && p.categorySource === e.categorySource
      ? p
      : { ...p, mustSee: e.mustSee, category: e.category, categorySource: e.categorySource };
  });
  const eligible = new Set(places.filter((p) => p.coords && p.category !== 'stay').map((p) => p.id));
  const known = new Set(places.map((p) => p.id));
  const keep = (ids: string[]): string[] => ids.filter((id) => eligible.has(id));
  const stays: Stay[] = snap.stays.map((st): Stay => {
    if (!st.placeId || known.has(st.placeId)) return st;
    const { placeId: _p, ...rest } = st;
    return rest;
  });
  const dwellOverrides = Object.fromEntries(Object.entries(snap.dwellOverrides).filter(([id]) => known.has(id)));
  let arr = { assignments: snap.assignments.map((a) => ({ ...a, placeIds: keep(a.placeIds) })), leftover: keep(snap.leftover) };
  // places that arrived in the meantime (found by name, enrichment) are in the scope but not in the snapshot: "didn't fit"
  const next = { ...s, places, stays, ...arr };
  const held = idsInTrip(arr);
  for (const p of scopedTripPlaces(next)) if (!held.has(p.id) && !stays.some((x) => x.placeId === p.id)) arr = getEngine().addToLeftover(arr, p.id);
  const settings = priced({ ...snap.settings, taxi: s.settings.taxi }, stays, places);
  set({ places, stays, settings, ...arr, dwellOverrides, hold: snap.hold.filter((id) => known.has(id)), manualEdits: snap.manualEdits, pick: null });
  const now = get();
  if (keyBefore) set({ scopeKey: scopeKeyOf(now) });
  if (!now.stays.length || OFF_TRIP_STEPS.has(now.step)) {
    set({ plan: null, travelReal: false, travelPartial: false });
    return;
  }
  reschedule(set, get);
  startRefine(set, get, true);
  askRates(set, get);
}

/** Keyboard focus goes to the affected place's control (its row may now be in another day). */
function focusAffected(e: HistoryEntry): void {
  if (!e.pid || typeof document === 'undefined') return;
  const region = document.querySelector('#board') ? '#board' : '#panel';
  if (document.querySelector(`${region} [data-pid="${e.pid.replace(/["\\]/g, '\\$&')}"]`)) {
    setFocusIntent(region, e.pid, ['move', 'down', 'up'], region === '#board' ? '[data-focus-heading]' : '.tabs [aria-current]');
  }
}

export function createTripSlice(set: SetFn, get: GetFn): TripActions {
  const nm = (id: string): string => get().places.find((p) => p.id === id)?.name ?? 'a place';
  const rec = (o: Parameters<typeof recordAction>[1], fn: () => void): void => recordAction(get, o, fn);
  const patch = (p: Partial<Settings>, label: string, key: string): void => {
    rec({ label, key: `set:${key}` }, () => runReplan(set, get, { settings: { ...get().settings, ...p } }));
  };

  /** Replace/add a stay and replan (in Explore only the data changes; the plan is made when a trip step opens). */
  const commitStays = (stays: Stay[], extra: Partial<TripFields> = {}): void => {
    const s = get();
    const placed = new Set(stays.map((x) => x.placeId).filter(Boolean));
    // a place that became a stay is no longer a stop
    let arr = arrOf(s);
    for (const id of placed) if (id) arr = getEngine().removePlace(arr, id);
    if (OFF_TRIP_STEPS.has(s.step)) {
      set({ stays, ...arr, ...extra, plan: null, travelReal: false, travelPartial: false });
      return;
    }
    runReplan(set, get, { stays, ...arr, ...extra });
  };

  return {
    dismissTravelNote: () => set({ travelNoteSeen: get().travelNote }),
    ensureTrip: () => {
      const s = get();
      const scope = selectScope(s);
      if (!scope.length) return;
      const key = scopeKeyOf(s);
      if (s.stays.length && s.scopeKey !== key && s.scopeKey) {
        // the selection moved on: keep stays, locks and every assignment that is still valid
        const r = reconcileScope(s);
        const byId = new Map(s.places.map((x) => [x.id, x]));
        const hold = [...new Set([...s.hold.filter((id) => r.leftover.includes(id)), ...r.added.filter((id) => byId.get(id)?.source === 'discover')])];
        const patchTo = { scopeKey: key, assignments: r.assignments, leftover: r.leftover, hold };
        if (s.manualEdits) {
          set(patchTo);
          reschedule(set, get);
          startRefine(set, get);
          askRates(set, get);
        } else runReplan(set, get, patchTo);
        return;
      }
      if (s.scopeKey !== key || !s.stays.length) {
        const places = tripPlaces(s);
        const st = defaultStay(places.length ? places : scope);
        if (!st) return;
        runReplan(set, get, { stays: [st], scopeKey: key, assignments: [], leftover: [], hold: [], manualEdits: false });
        return;
      }
      if (!s.plan) get().recomputePlan();
      // retry real travel times when the last attempt did not complete (router down, cool-down over)
      startRefine(set, get, !get().travelReal && Date.now() - refineAt > 60_000);
      askRates(set, get);
    },

    recomputePlan: () => {
      const s = get();
      if (!s.stays.length || !REAL_STEPS.has(s.step)) return set({ plan: null });
      if (s.assignments.length === s.settings.days) {
        reschedule(set, get);
        startRefine(set, get);
        askRates(set, get);
      } else runReplan(set, get, {});
    },

    setDays: (n) => {
      const s = get();
      const days = Math.max(1, Math.min(10, Math.round(n)));
      if (days === s.settings.days) return;
      rec({ label: `change the trip to ${days} day${days === 1 ? '' : 's'}`, key: 'set:days' }, () => {
        const arr = getEngine().resizeDays(arrOf(s), days);
        runReplan(set, get, { settings: { ...s.settings, days }, ...arr });
      });
    },
    setStartDate: (startDate) => patch({ startDate }, 'change the start date', 'start'),
    setLeaveTime: (leaveTime) => patch({ leaveTime, backBy: fitWindow(leaveTime, get().settings.backBy).backBy }, 'change the leave time', 'leave'),
    setBackBy: (backBy) => patch({ backBy: fitWindow(get().settings.leaveTime, backBy).backBy }, 'change the back-by time', 'back'),
    setWalkLimit: (walkLimitMin) => patch({ walkLimitMin }, 'change the walking limit', 'walk'),
    setPace: (pace) => patch({ pace }, `set the pace to ${pace}`, 'pace'),
    setMealBreaks: (mealBreaks) => patch({ mealBreaks }, `turn meal breaks ${mealBreaks ? 'on' : 'off'}`, 'meals'),
    setBudget: (transportBudget) => patch({ transportBudget }, 'change the transport budget', 'budget'),

    startPick: (index) => {
      const origin = index === null ? undefined : get().stays[index];
      set({
        pick: origin ? { index, origin } : { index },
        announce:
          index === null
            ? 'Adding a stay. Click a pin or anywhere on the map. Escape cancels.'
            : `Moving stay ${index + 1}. Click a pin or the map, or use the arrow keys to nudge the marker (Shift for bigger steps). Enter confirms, Escape cancels.`,
      });
    },
    cancelPick: () => {
      const { pick, stays } = get();
      if (!pick) return;
      if (pick.index !== null && pick.origin && stays[pick.index] && stays[pick.index] !== pick.origin) {
        const next = stays.map((x, i) => (i === pick.index ? pick.origin! : x));
        set({ pick: null, announce: 'Move cancelled' });
        rec({ label: `cancel moving stay ${pick.index + 1}` }, () => commitStays(next));
      } else set({ pick: null, announce: pick.index === null ? 'Adding a stay cancelled' : 'Move cancelled' });
    },
    confirmPick: () => {
      const { pick, stays } = get();
      if (!pick) return;
      set({ pick: null, announce: pick.index !== null && stays[pick.index] ? `Stay ${pick.index + 1} placed` : 'Stay placed' });
    },

    placeStay: (spec) =>
      rec({ label: placeStayLabel(get(), spec.name) }, () => {
      const s = get();
      const pick = s.pick ?? { index: 0 };
      const base = { name: spec.name, coords: spec.coords, ...(spec.placeId ? { placeId: spec.placeId } : {}) };
      const key = scopeKeyOf(s);
      // no stay yet, or stays of an older selection (Explore): start fresh for this selection
      if (!s.stays.length || s.scopeKey !== key) {
        set({ pick: null, announce: `Stay: ${spec.name}` });
        commitStays([{ ...base, id: 'stay-1', fromNight: 0 }], { scopeKey: key, assignments: [], leftover: [], manualEdits: false });
        return;
      }
      const idx = pick.index !== null && s.stays[pick.index] ? pick.index : null;
      if (idx !== null) {
        const old = s.stays[idx]!;
        const next = s.stays.map((x, i) => (i === idx ? { ...base, id: old.id, fromNight: old.fromNight } : x));
        set({ pick: null, announce: `Stay ${idx + 1} moved to ${spec.name}` });
        commitStays(next);
        return;
      }
      const night = nightsFree(s.stays, s.settings.days, Math.ceil(s.settings.days / 2));
      if (night === null) {
        set({ pick: null, announce: 'Extra stays need a trip of at least 3 days with a free night' });
        return;
      }
      const n = s.stays.reduce((m, x) => Math.max(m, Number(/(\d+)$/.exec(x.id)?.[1] ?? 0)), 0) + 1;
      set({ pick: null, announce: `Stay added: ${spec.name}` });
      commitStays([...s.stays, { ...base, id: `stay-${n}`, fromNight: night }]);
      }),

    stayHere: (placeId) => {
      const s = get();
      const p = s.places.find((x) => x.id === placeId);
      if (!p?.coords) return;
      const pick = s.pick ?? { index: 0 };
      set({ pick });
      get().placeStay({ name: p.name, coords: p.coords, placeId: p.id });
    },

    moveStayTo: (index, coords) =>
      rec({ label: `move stay ${index + 1}`, key: `stay:${index}` }, () => {
      const s = get();
      const old = s.stays[index];
      if (!old) return;
      // dragging detaches the stay from its place: "Custom stay" unless it already had a custom name
      const { placeId: _p, ...rest } = old;
      const moved: Stay = { ...rest, coords, name: old.placeId ? 'Custom stay' : old.name };
      const origin = s.pick?.index === index ? (s.pick.origin ?? old) : undefined;
      set({
        ...(origin ? { pick: { index, origin } } : {}),
        announce: `Stay ${index + 1} at ${fmtLL(coords)}`,
      });
      commitStays(s.stays.map((x, i) => (i === index ? moved : x)));
      }),

    removeStay: (index) => {
      const s = get();
      if (index <= 0 || !s.stays[index]) return;
      rec({ label: `remove stay ${index + 1}` }, () => commitStays(s.stays.filter((_, i) => i !== index)));
    },

    setStayFromNight: (index, night) => {
      const s = get();
      const st = s.stays[index];
      if (!st || index === 0) return;
      const n = Math.max(1, Math.min(s.settings.days - 2, night));
      if (n === st.fromNight || s.stays.some((x, i) => i !== index && x.fromNight === n)) return;
      rec({ label: `change when stay ${index + 1} starts`, key: `night:${index}` }, () => commitStays(s.stays.map((x, i) => (i === index ? { ...x, fromNight: n } : x))));
    },

    movePlaceTo: (id, day, beforeId) => {
      const s = get();
      const to = dayWord(day);
      rec({ label: `move ${nm(id)} to ${to}`, pid: id, toast: `Moved ${nm(id)} to ${to}` }, () =>
        reschedule(set, get, true, getEngine().movePlace(arrOf(s), id, day, beforeId)),
      );
    },
    nudgePlace: (id, dir) => {
      const s = get();
      const how = dir < 0 ? 'earlier' : 'later';
      rec({ label: `move ${nm(id)} ${how}`, pid: id, toast: `Moved ${nm(id)} ${how}` }, () =>
        reschedule(set, get, true, getEngine().nudge(arrOf(s), id, dir)),
      );
    },
    setDwell: (id, minutes) => {
      const s = get();
      rec({ label: `change the time at ${nm(id)}`, pid: id, key: `dwell:${id}` }, () => {
        set({ dwellOverrides: { ...s.dwellOverrides, [id]: Math.max(15, Math.round(minutes)) } });
        reschedule(set, get, true);
      });
    },
    toggleLock: (day) => {
      const s = get();
      const locked = !s.assignments[day]?.locked;
      rec({ label: `${locked ? 'lock' : 'unlock'} Day ${day + 1}` }, () => reschedule(set, get, false, getEngine().setLocked(arrOf(s), day, locked)));
    },
    tidyDay: (day) => {
      const s = get();
      if (!s.stays.length || !s.assignments[day]) return;
      rec({ label: `tidy Day ${day + 1}` }, () => {
        const plan = getEngine().tidy(tripStateOf(s), day);
        set({ plan, assignments: plan.assignments, leftover: plan.leftover, manualEdits: true });
      });
    },
    // the explicit "Re-plan": placed again from scratch, so places held in "didn't fit" are scheduled too
    replanNow: () => rec({ label: 're-plan automatically' }, () => runReplan(set, get, { hold: [] })),

    addDiscovered: (place) =>
      rec({ label: `add ${place.name.slice(0, 80)} to the trip`, pid: place.id }, () => {
      const s = get();
      if (!place.coords || s.places.some((p) => p.id === place.id)) return;
      const before = scopeKeyOf(s);
      // clipped to the limits a saved trip enforces, so one odd provider record can never make a trip unreadable
      const clip = (v: string | undefined, n: number): string | undefined => (v === undefined ? v : v.slice(0, n));
      const added: Place = { ...place, name: place.name.slice(0, 200), source: 'discover' };
      if (added.address) added.address = clip(added.address, 300)!;
      if (added.city) added.city = clip(added.city, 120)!;
      if (added.region) added.region = clip(added.region, 120)!;
      // membership is explicit (source === 'discover', see selectors.isAdded): no country/type/city selection is touched,
      // except that the city chip of an already selected country shows as selected
      const key = `${place.countryCode ?? '??'}|${place.city ?? 'Elsewhere'}`;
      const cities = s.countries[place.countryCode ?? '??'] ? { ...s.cities, [key]: true } : s.cities;
      set({ places: [...s.places, added], cities });
      const now = get();
      if (now.scopeKey === before) set({ scopeKey: scopeKeyOf(now) });
      if (!now.stays.length) return;
      set({ hold: [...new Set([...now.hold, added.id])] });
      const arr = getEngine().addToLeftover(arrOf(get()), added.id);
      reschedule(set, get, false, arr);
      }),
    removeDiscovered: (id) => {
      const s = get();
      const target = s.places.find((p) => p.id === id);
      if (!target || target.source !== 'discover') return;
      rec({ label: `remove ${target.name.slice(0, 80)} from the trip` }, () => {
      const before = scopeKeyOf(s);
      const { [id]: _d, ...dwell } = s.dwellOverrides;
      set({ places: s.places.filter((p) => p.id !== id), dwellOverrides: dwell, hold: s.hold.filter((x) => x !== id) });
      const now = get();
      if (now.scopeKey === before) set({ scopeKey: scopeKeyOf(now) });
      if (!now.stays.length) return;
      reschedule(set, get, false, getEngine().removePlace(arrOf(now), id));
      });
    },
    setPlanView: (planView) => set({ planView }),
    undo: () => {
      const h = useHistory.getState();
      const e = h.past[h.past.length - 1];
      if (!e) return;
      focusAffected(e);
      applySnapshot(set, get, e.before);
      useHistory.setState({ past: h.past.slice(0, -1), future: [...h.future, e], said: `Undid: ${e.label}`, toast: null });
    },
    redo: () => {
      const h = useHistory.getState();
      const e = h.future[h.future.length - 1];
      if (!e) return;
      focusAffected(e);
      applySnapshot(set, get, e.after);
      useHistory.setState({ past: [...h.past, e], future: h.future.slice(0, -1), said: `Redid: ${e.label}`, toast: null });
    },
  };
}

/** Nearest saved place's city, for the stay rows ("From day 1 · Istanbul"). */
export function stayCity(stay: Stay, places: Place[]): string | undefined {
  if (stay.placeId) {
    const p = places.find((x) => x.id === stay.placeId);
    if (p?.city) return p.city;
  }
  let best: Place | undefined;
  let bd = Infinity;
  for (const p of places) {
    if (!p.coords) continue;
    const d = haversineM(stay.coords, p.coords);
    if (d < bd) {
      bd = d;
      best = p;
    }
  }
  return best?.city;
}
