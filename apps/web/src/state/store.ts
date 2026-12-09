import { create } from 'zustand';
import { CATEGORY_LABEL, type Category, type LatLng, type Place } from '@detour/shared';
import { clearHistory, recordAction, touchPlace } from './history';
import type { ImportStats } from '../lib/importer';
import { reduceEnrichment, unlocatePlace, type EnrichBatch, type EnrichMap } from '../lib/enrichMerge';
import { engineReady, getEngine, whenEngine } from './engine';
import { mergePlaces } from '../lib/lists';
import { readAerial, readLookupFlags, writeAerial, writeLookupFlags, type LookupFlags } from './lookupFlags';
import { cityKey, placeCity, selectScope } from './selectors';
import { DEFAULT_FILTERS, type DiscoverFilters } from '../screens/discover/filters';
import {
  createTripSlice,
  emptyTrip,
  resetTripRuntime,
  scopeKeyOf,
  tripPlaces,
  type TripActions,
  type TripFields,
  type TripUi,
} from './tripSlice';

export type { PickState, PlanView } from './tripSlice';

export type Step = 'import' | 'explore' | 'discover' | 'setup' | 'plan';
export const STEPS: Array<{ key: Step; label: string }> = [
  { key: 'import', label: 'Import' },
  { key: 'explore', label: 'Explore' },
  { key: 'discover', label: 'Discover' },
  { key: 'setup', label: 'Trip setup' },
  { key: 'plan', label: 'Plan' },
];
export type Theme = 'light' | 'dark';
export type PinMode = 'numbers' | 'icons';

export interface StayCandidate {
  placeId: string;
  name: string;
  coords: LatLng;
}

/** Everything that is persisted (sessionStorage only). */
export interface PersistedState extends TripFields {
  places: Place[];
  /** Exported without coordinates. */
  unresolved: Place[];
  importStats: ImportStats | null;
  /** Selected countries (ISO code -> true). */
  countries: Record<string, boolean>;
  /** Selected cities, keyed `CC|city`. */
  cities: Record<string, boolean>;
  /** Selected type filter; empty = all types. */
  cats: Partial<Record<Category, boolean>>;
  /** Selected Google Maps lists (chip name -> true); empty = all lists. */
  lists: Record<string, boolean>;
  stayCandidates: StayCandidate[];
  /** Background enrichment progress per place id (services/enrich.ts); survives a reload. */
  enrich: EnrichMap;
  /** Discover filters (kept when leaving and returning). */
  discover: DiscoverFilters;
  theme: Theme;
  pinMode: PinMode;
  step: Step;
}

/** What a restored trip (file or share link) sets; everything else starts empty. */
export type TripSnapshot = Pick<
  PersistedState,
  | 'places' | 'unresolved' | 'importStats' | 'countries' | 'cities' | 'cats' | 'lists' | 'stayCandidates' | 'enrich'
  | 'stays' | 'settings' | 'assignments' | 'leftover' | 'dwellOverrides' | 'manualEdits'
>;

export interface UiState {
  hydrated: boolean;
  /** Search text of the place list (not persisted). */
  q: string;
  /** Place highlighted from the list (pin scales up). */
  hotId: string | null;
  /** Country hovered in the list (border thickens). */
  hoverCC: string | null;
  /** City chip hovered/focused (ring + label on map). */
  hoverCity: { cc: string; city: string } | null;
  /** Place whose popup should open + fly. `n` makes repeated requests distinct. */
  focusPlace: { id: string; n: number; kb?: boolean } | null;
  /** Place (OSM id or saved id) whose detail sheet is open in Discover. */
  discoverSel: string | null;
  /** Online place lookups: the user's switch and the one-time notice (session flags, not part of the trip). */
  lookups: LookupFlags;
  /** "Use aerial views when no photo is found" (Trip menu; session flag). */
  aerialViews: boolean;
  /** The trip could not be kept in sessionStorage (too large): shown as a note, save to a file instead. */
  persistFailed: boolean;
}

export interface Actions extends TripActions {
  loadImport(places: Place[], unresolved: Place[], stats: ImportStats): void;
  toggleCountry(cc: string): void;
  clearCountries(): void;
  toggleCity(key: string): void;
  setCountryCities(cc: string, on: boolean): void;
  toggleCategory(c: Category): void;
  clearCategories(): void;
  toggleList(name: string): void;
  clearLists(): void;
  /**
   * Import more files into the session (`add`) or start over with them (`replace`, same as loadImport). Added places
   * are merged by cid / ftid / name + position, their lists united; the current selections stay.
   */
  mergeImport(places: Place[], unresolved: Place[], stats: ImportStats, mode: 'add' | 'replace'): void;
  setQuery(q: string): void;
  toggleMustSee(id: string): void;
  setCategory(id: string, c: Category): void;
  addStayCandidate(id: string): void;
  removeStayCandidate(id: string): void;
  setTheme(t: Theme): void;
  setPinMode(m: PinMode): void;
  setStep(s: Step): void;
  setDiscover(patch: Partial<DiscoverFilters>): void;
  selectDiscover(id: string | null): void;
  setHot(id: string | null): void;
  setHoverCC(cc: string | null): void;
  setHoverCity(v: { cc: string; city: string } | null): void;
  /** Fly to a place and open its popup; `kb` moves keyboard focus into the popup. */
  focus(id: string, kb?: boolean): void;
  /** "Start over / import another file": clears all imported data and selections. */
  startOver(): void;
  /** One batch of background-enrichment results (lib/enrichMerge.ts); at most one plan refresh per call. */
  applyEnrichment(batch: EnrichBatch): void;
  /** "Not right - remove from map": a place located by name goes back to the saved-by-name list. */
  unlocate(id: string): void;
  /** The "Look up place details online" switch. */
  setLookups(on: boolean): void;
  setAerialViews(on: boolean): void;
  /** The one-time notice in Explore was answered (`off` also switches lookups off). */
  answerLookupsNotice(off: boolean): void;
  setPersistFailed(v: boolean): void;
  /** Restore a trip file / shared trip: replaces the session and opens the plan (Explore when there is none). */
  loadTrip(t: TripSnapshot): void;
}

export type State = PersistedState & UiState & TripUi & Actions;

/** Steps that show the trip (they need stays and a plan). */
export const TRIP_STEPS: readonly Step[] = ['discover', 'setup', 'plan'];

export const initialTheme = (): Theme =>
  typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';

const emptyData = (): Pick<
  PersistedState,
  'places' | 'unresolved' | 'importStats' | 'countries' | 'cities' | 'cats' | 'lists' | 'stayCandidates' | 'discover' | 'enrich'
> => ({
  places: [],
  unresolved: [],
  importStats: null,
  countries: {},
  cities: {},
  cats: {},
  lists: {},
  stayCandidates: [],
  enrich: {},
  discover: { ...DEFAULT_FILTERS },
});

const mapPlace = (places: Place[], id: string, f: (p: Place) => Place): Place[] =>
  places.map((p) => (p.id === id ? f(p) : p));

export const useStore = create<State>()((set, get) => ({
  ...emptyData(),
  ...emptyTrip(),
  theme: initialTheme(),
  pinMode: 'numbers',
  step: 'import',
  hydrated: false,
  q: '',
  hotId: null,
  hoverCC: null,
  hoverCity: null,
  focusPlace: null,
  discoverSel: null,
  lookups: readLookupFlags(),
  aerialViews: readAerial(),
  persistFailed: false,
  setAerialViews: (on) => {
    writeAerial(on);
    set({ aerialViews: on });
  },

  setLookups: (on) => {
    const l = { ...get().lookups, on, ack: true };
    writeLookupFlags(l);
    set({ lookups: l });
  },
  answerLookupsNotice: (off) => {
    const l = { ...get().lookups, ack: true, ...(off ? { on: false } : {}) };
    writeLookupFlags(l);
    set({ lookups: l });
  },
  setPersistFailed: (persistFailed) => set({ persistFailed }),

  loadImport: (places, unresolved, importStats) =>
    {
    resetTripRuntime();
    clearHistory();
    set({ ...emptyData(), ...emptyTrip(), places, unresolved, importStats, step: 'import', q: '' });
  },

  mergeImport: (places, unresolved, stats, mode) => {
    if (mode === 'replace' || get().places.length + get().unresolved.length === 0) {
      get().loadImport(places, unresolved, stats);
      return;
    }
    const m = mergePlaces([...get().places, ...get().unresolved], [...places, ...unresolved]);
    const cur = get().importStats;
    // keep what is already located: a place the merge sees as new stays new; ids of existing places never change
    const total = (cur?.total ?? 0) + stats.total;
    set({
      places: m.places,
      unresolved: m.unresolved,
      importStats: { total, withCoords: m.places.length, recoveredFromUrl: (cur?.recoveredFromUrl ?? 0) + stats.recoveredFromUrl, unresolved: m.unresolved.length, duplicatesRemoved: (cur?.duplicatesRemoved ?? 0) + m.duplicates, missingCountry: m.places.filter((p) => !p.countryCode).length, skipped: (cur?.skipped ?? 0) + stats.skipped },
    });
  },
  toggleCountry: (cc) => {
    const on = !get().countries[cc];
    const cities = { ...get().cities };
    for (const p of get().places) {
      if ((p.countryCode ?? '??') === cc) cities[cityKey(p.countryCode, placeCity(p))] = on;
    }
    set({ countries: { ...get().countries, [cc]: on }, cities });
  },
  clearCountries: () => set({ countries: {}, cities: {} }),
  toggleCity: (key) => set({ cities: { ...get().cities, [key]: !get().cities[key] } }),
  setCountryCities: (cc, on) => {
    const cities = { ...get().cities };
    for (const p of get().places) {
      if ((p.countryCode ?? '??') === cc) cities[cityKey(p.countryCode, placeCity(p))] = on;
    }
    set({ cities });
  },
  toggleCategory: (c) => set({ cats: { ...get().cats, [c]: !get().cats[c] } }),
  clearCategories: () => set({ cats: {} }),
  toggleList: (name) => set({ lists: { ...get().lists, [name]: !get().lists[name] } }),
  clearLists: () => set({ lists: {} }),
  setQuery: (q) => set({ q }),

  toggleMustSee: (id) => {
    const p = get().places.find((x) => x.id === id);
    if (!p) return;
    touchPlace(id);
    recordAction(get, { label: `${p.mustSee ? 'unmark' : 'mark'} ${p.name.slice(0, 80)} as must-see`, pid: id }, () =>
      set({ places: mapPlace(get().places, id, (x) => ({ ...x, mustSee: !x.mustSee })) }),
    );
  },
  setCategory: (id, category) => {
    const p = get().places.find((x) => x.id === id);
    if (!p) return;
    touchPlace(id);
    recordAction(get, { label: `change the type of ${p.name.slice(0, 80)} to ${CATEGORY_LABEL[category]}`, pid: id }, () =>
      set({ places: mapPlace(get().places, id, (x) => ({ ...x, category, categorySource: 'manual' })) }),
    );
  },

  addStayCandidate: (id) => {
    const p = get().places.find((x) => x.id === id);
    if (!p?.coords || get().stayCandidates.some((s) => s.placeId === id)) return;
    set({ stayCandidates: [...get().stayCandidates, { placeId: id, name: p.name, coords: p.coords }] });
  },
  removeStayCandidate: (id) => set({ stayCandidates: get().stayCandidates.filter((s) => s.placeId !== id) }),

  setTheme: (theme) => set({ theme }),
  setPinMode: (pinMode) => set({ pinMode }),
  setStep: (step) => {
    const s = get();
    if (TRIP_STEPS.includes(step) && selectScope(s).length === 0) return;
    // the planner is a separate chunk: a trip step opens as soon as it has loaded
    if (TRIP_STEPS.includes(step) && !engineReady()) return whenEngine(() => get().setStep(step));
    set({ step, pick: null, discoverSel: null, planView: step === 'plan' ? s.planView : 'all' });
    if (TRIP_STEPS.includes(step)) get().ensureTrip();
  },
  setDiscover: (patch) => set({ discover: { ...get().discover, ...patch } }),
  selectDiscover: (discoverSel) => set({ discoverSel }),
  setHot: (hotId) => set({ hotId }),
  setHoverCC: (hoverCC) => set({ hoverCC }),
  setHoverCity: (hoverCity) => set({ hoverCity }),
  focus: (id, kb) => set({ focusPlace: { id, n: (get().focusPlace?.n ?? 0) + 1, ...(kb ? { kb } : {}) } }),

  startOver: () => {
    resetTripRuntime();
    clearHistory();
    set({ ...emptyData(), ...emptyTrip(), step: 'import', q: '', hotId: null, hoverCC: null, hoverCity: null });
  },

  applyEnrichment: (batch) => {
    const s = get();
    if (s.stays.length > 0 && !engineReady()) return whenEngine(() => get().applyEnrichment(batch));
    const out = reduceEnrichment(s, batch);
    if (!out.changed && out.cities === s.cities && out.countries === s.countries) return;
    const keyBefore = s.scopeKey === scopeKeyOf(s);
    set({ places: out.places, unresolved: out.unresolved, enrich: out.enrich, cities: out.cities, countries: out.countries });
    let now = get();
    if (keyBefore) set({ scopeKey: scopeKeyOf(now) });
    // places found by name join the plan like a Discover addition: into "didn't fit", never reshuffling
    const fresh = out.located.filter((p) => tripPlaces(now).some((x) => x.id === p.id));
    if (fresh.length > 0 && now.stays.length > 0 && keyBefore) {
      let arr = { assignments: now.assignments, leftover: now.leftover };
      for (const p of fresh) arr = getEngine().addToLeftover(arr, p.id);
      set({ ...arr, hold: [...new Set([...now.hold, ...fresh.map((p) => p.id)])] });
      get().recomputePlan();
      return;
    }
    // new hours / visit lengths: re-time the plan once per batch; only re-order when nobody has edited it
    now = get();
    const inPlan = (id: string): boolean => now.assignments.some((a) => a.placeIds.includes(id)) || now.leftover.includes(id);
    if (out.timingChanged.some(inPlan) && now.stays.length > 0) {
      if (!now.manualEdits && keyBefore && (now.step === 'setup' || now.step === 'explore')) now.replanNow();
      else if (now.step === 'discover' || now.step === 'setup' || now.step === 'plan') now.recomputePlan();
    }
  },

  unlocate: (id) => {
    const s = get();
    if (s.stays.length > 0 && !engineReady()) return whenEngine(() => get().unlocate(id));
    const p = s.places.find((x) => x.id === id);
    if (!p || p.coordsSource !== 'lookup' || p.source === 'discover') return;
    const keyBefore = s.scopeKey === scopeKeyOf(s);
    const { [id]: _d, ...dwell } = s.dwellOverrides;
    set({
      places: s.places.filter((x) => x.id !== id),
      unresolved: [...s.unresolved, unlocatePlace(p)],
      enrich: { ...s.enrich, [id]: { resolved: 'none' } },
      dwellOverrides: dwell,
      hold: s.hold.filter((x) => x !== id),
      stayCandidates: s.stayCandidates.filter((x) => x.placeId !== id),
    });
    const now = get();
    if (keyBefore) set({ scopeKey: scopeKeyOf(now) });
    if (now.stays.length === 0) return;
    set({ ...getEngine().removePlace({ assignments: now.assignments, leftover: now.leftover }, id) });
    get().recomputePlan();
  },

  loadTrip: (t) => {
    resetTripRuntime();
    clearHistory();
    const step = t.assignments.length > 0 && t.stays.length > 0 ? 'plan' : 'explore';
    // places the user added from Discover stay in "didn't fit" until they are moved or a re-plan is asked for
    const held = new Set(t.places.filter((p) => p.source === 'discover').map((p) => p.id));
    set({ ...emptyData(), ...emptyTrip(), ...t, step: 'import', q: '', hotId: null, hoverCC: null, hoverCity: null, hold: t.leftover.filter((id) => held.has(id)) });
    set({ scopeKey: scopeKeyOf(get()) });
    get().setStep(step);
  },

  ...createTripSlice(set, get),
}));
