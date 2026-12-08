import { normalizeFilters } from '../screens/discover/filters';
import { TRIP_STEPS, useStore, type PersistedState, type State, type Theme } from './store';

/** Bump when the persisted shape changes incompatibly. */
export const STORAGE_KEY = 'detour:state:v1';
const DEBOUNCE_MS = 300;

const pick = (s: State): Omit<PersistedState, 'theme'> => ({
  places: s.places,
  unresolved: s.unresolved,
  importStats: s.importStats,
  countries: s.countries,
  cities: s.cities,
  cats: s.cats,
  stayCandidates: s.stayCandidates,
  enrich: s.enrich,
  discover: s.discover,
  stays: s.stays,
  settings: s.settings,
  assignments: s.assignments,
  leftover: s.leftover,
  dwellOverrides: s.dwellOverrides,
  hold: s.hold,
  scopeKey: s.scopeKey,
  manualEdits: s.manualEdits,
  pinMode: s.pinMode,
  step: s.step,
});

const THEME_KEY = 'detour:theme';
/** Theme is a preference, not user data: the only thing kept in localStorage. */
export function readTheme(): Theme | null {
  try {
    const t = localStorage.getItem(THEME_KEY);
    return t === 'dark' || t === 'light' ? t : null;
  } catch {
    return null;
  }
}

let enabled = true;
/** Disable persistence (used for synthetic dev data). */
export function disablePersistence(): void {
  enabled = false;
}

/** Session-only: survives a reload in the same tab, gone when the tab/session closes. */
export function hydrate(): void {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    const saved = raw ? (JSON.parse(raw) as Partial<PersistedState>) : null;
    if (saved && Array.isArray(saved.places)) {
      const step = saved.places.length === 0 || saved.step === 'import' ? 'import' : (saved.step ?? 'explore');
      useStore.setState({ ...saved, discover: normalizeFilters(saved.discover), theme: readTheme() ?? useStore.getState().theme, step });
    }
  } catch {
    /* private mode / blocked or corrupt storage: start empty */
  }
  useStore.setState({ hydrated: true, theme: readTheme() ?? useStore.getState().theme });
  // the plan is derived: rebuild it from the saved settings, stays and order
  const st = useStore.getState();
  if (TRIP_STEPS.includes(st.step)) st.ensureTrip();
}

export function startPersisting(): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = (): void => {
    timer = undefined;
    if (!enabled) return;
    const s = useStore.getState();
    if (!s.hydrated) return;
    try {
      if (s.places.length === 0 && s.unresolved.length === 0) sessionStorage.removeItem(STORAGE_KEY);
      else sessionStorage.setItem(STORAGE_KEY, JSON.stringify(pick(s)));
    } catch {
      /* quota exceeded or storage unavailable: keep working in memory */
    }
  };
  let last = pick(useStore.getState());
  let theme = useStore.getState().theme;
  useStore.subscribe((s) => {
    if (s.theme !== theme) {
      theme = s.theme;
      try {
        localStorage.setItem(THEME_KEY, theme);
      } catch {
        /* ignore */
      }
    }
    const next = pick(s);
    if (Object.keys(next).every((k) => next[k as keyof typeof next] === last[k as keyof typeof last])) return;
    last = next;
    if (timer) clearTimeout(timer);
    timer = setTimeout(flush, DEBOUNCE_MS);
  });
  addEventListener('pagehide', () => timer && flush());
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && timer && flush());
}
