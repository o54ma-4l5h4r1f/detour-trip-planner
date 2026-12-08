import { create } from 'zustand';
import type { Category, LatLng, Place } from '@detour/shared';
import type { ImportStats } from '../lib/importer';
import { cityKey, placeCity, selectScope } from './selectors';
import {
  createTripSlice,
  emptyTrip,
  resetTripRuntime,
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
  stayCandidates: StayCandidate[];
  theme: Theme;
  pinMode: PinMode;
  step: Step;
}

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
  focusPlace: { id: string; n: number } | null;
}

export interface Actions extends TripActions {
  loadImport(places: Place[], unresolved: Place[], stats: ImportStats): void;
  toggleCountry(cc: string): void;
  clearCountries(): void;
  toggleCity(key: string): void;
  setCountryCities(cc: string, on: boolean): void;
  toggleCategory(c: Category): void;
  clearCategories(): void;
  setQuery(q: string): void;
  toggleMustSee(id: string): void;
  setCategory(id: string, c: Category): void;
  addStayCandidate(id: string): void;
  removeStayCandidate(id: string): void;
  setTheme(t: Theme): void;
  setPinMode(m: PinMode): void;
  setStep(s: Step): void;
  setHot(id: string | null): void;
  setHoverCC(cc: string | null): void;
  setHoverCity(v: { cc: string; city: string } | null): void;
  focus(id: string): void;
  /** "Start over / import another file": clears all imported data and selections. */
  startOver(): void;
}

export type State = PersistedState & UiState & TripUi & Actions;

/** Steps that show the trip (they need stays and a plan). */
export const TRIP_STEPS: readonly Step[] = ['discover', 'setup', 'plan'];

export const initialTheme = (): Theme =>
  typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';

const emptyData = (): Pick<
  PersistedState,
  'places' | 'unresolved' | 'importStats' | 'countries' | 'cities' | 'cats' | 'stayCandidates'
> => ({
  places: [],
  unresolved: [],
  importStats: null,
  countries: {},
  cities: {},
  cats: {},
  stayCandidates: [],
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

  loadImport: (places, unresolved, importStats) =>
    {
    resetTripRuntime();
    set({ ...emptyData(), ...emptyTrip(), places, unresolved, importStats, step: 'import', q: '' });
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
  setQuery: (q) => set({ q }),

  toggleMustSee: (id) =>
    set({ places: mapPlace(get().places, id, (p) => ({ ...p, mustSee: !p.mustSee })) }),
  setCategory: (id, category) =>
    set({ places: mapPlace(get().places, id, (p) => ({ ...p, category, categorySource: 'manual' })) }),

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
    set({ step, pick: null, planView: step === 'plan' ? s.planView : 'all' });
    if (TRIP_STEPS.includes(step)) get().ensureTrip();
  },
  setHot: (hotId) => set({ hotId }),
  setHoverCC: (hoverCC) => set({ hoverCC }),
  setHoverCity: (hoverCity) => set({ hoverCity }),
  focus: (id) => set({ focusPlace: { id, n: (get().focusPlace?.n ?? 0) + 1 } }),

  startOver: () => {
    resetTripRuntime();
    set({ ...emptyData(), ...emptyTrip(), step: 'import', q: '', hotId: null, hoverCC: null, hoverCity: null });
  },

  ...createTripSlice(set, get),
}));
