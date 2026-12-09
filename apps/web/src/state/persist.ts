import { evictCaches, purgeLegacyCaches } from '../engine/sessionCache';
import { exportTrip, importTrip, TripFileError, type ParsedTrip } from '../lib/tripFile';
import { normalizeFilters } from '../screens/discover/filters';
import { loadHistory, parseHistory, serializeHistory, trimHistory, useHistory } from './history';
import { whenEngine } from './engine';
import { STEPS, TRIP_STEPS, useStore, type PinMode, type State, type Step, type Theme } from './store';

/** Bump when the persisted shape changes incompatibly. */
export const STORAGE_KEY = 'detour:state:v1';
/** A state that could not be restored is kept here (only when small) for inspection; never read back. */
export const CORRUPT_KEY = 'detour:state:corrupt';
const CORRUPT_MAX = 200_000;
const PHOTOS_KEY = 'detour:photos';
/** Undo history (sessionStorage only, next to the trip; dropped first when the storage is full). */
export const HISTORY_KEY = 'detour:history:v1';
const DEBOUNCE_MS = 300;

/** UI fields stored next to the trip (everything else is the trip file shape, validated by the same code). */
interface PersistedUi {
  step: Step;
  pinMode: PinMode;
  discover: unknown;
  hold: string[];
  scopeKey: string;
}

/** What is written to sessionStorage: a trip file (same validators on the way back) plus the UI fields. */
export function serializeState(s: State): string {
  const ui: PersistedUi = { step: s.step, pinMode: s.pinMode, discover: s.discover, hold: s.hold, scopeKey: s.scopeKey };
  return JSON.stringify({ ...exportTrip(s), ui });
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Validate a persisted blob with the trip-file validators plus the UI fields. A damaged plan (stays, days) is
 * dropped and rebuilt from the places and settings; anything else wrong throws.
 */
export function parseState(raw: string): { trip: ParsedTrip; ui: Omit<PersistedUi, 'discover'> & { discover: ReturnType<typeof normalizeFilters> } } {
  const json: unknown = JSON.parse(raw);
  let trip: ParsedTrip;
  try {
    trip = importTrip(json);
  } catch (e) {
    if (!(e instanceof TripFileError) || e.code !== 'invalid' || !isObj(json)) throw e;
    trip = importTrip({ ...json, stays: [], assignments: [], leftover: [], dwellOverrides: {}, stayCandidates: [] });
  }
  const u = isObj(json) && isObj(json.ui) ? json.ui : {};
  const ids = new Set(trip.leftover);
  return {
    trip,
    ui: {
      step: STEPS.some((x) => x.key === u.step) && trip.places.length > 0 ? (u.step as Step) : 'import',
      pinMode: u.pinMode === 'icons' ? 'icons' : 'numbers',
      discover: normalizeFilters(u.discover),
      hold: Array.isArray(u.hold) ? u.hold.filter((x): x is string => typeof x === 'string' && ids.has(x)) : [],
      scopeKey: trip.stays.length > 0 && typeof u.scopeKey === 'string' && u.scopeKey.length < 2_000_000 ? u.scopeKey : '',
    },
  };
}

/** The fields whose change schedules a write (identity compare). */
const pick = (s: State) => ({
  places: s.places,
  unresolved: s.unresolved,
  importStats: s.importStats,
  countries: s.countries,
  cities: s.cities,
  cats: s.cats,
  lists: s.lists,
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

/** Session-only: survives a reload in the same tab, gone when the tab/session closes. Never throws. */
export function hydrate(): void {
  const theme = (): Theme => readTheme() ?? useStore.getState().theme;
  purgeLegacyCaches(); // entries of the old cache scheme; the saved trip and the flags are never touched
  let raw: string | null = null;
  try {
    raw = sessionStorage.getItem(STORAGE_KEY);
  } catch {
    /* private mode / blocked storage: start empty */
  }
  if (raw) {
    try {
      const { trip, ui } = parseState(raw);
      useStore.setState({ ...trip, ...ui, theme: theme() });
      try {
        const h = sessionStorage.getItem(HISTORY_KEY);
        if (h) loadHistory(parseHistory(h));
      } catch {
        /* no history */
      }
    } catch {
      // damaged, hand-edited, hostile or from an incompatible version: start clean (Import screen)
      try {
        sessionStorage.removeItem(STORAGE_KEY);
        sessionStorage.removeItem(HISTORY_KEY);
        if (raw.length <= CORRUPT_MAX) sessionStorage.setItem(CORRUPT_KEY, raw);
        else sessionStorage.removeItem(CORRUPT_KEY);
      } catch {
        /* ignore */
      }
    }
  }
  useStore.setState({ hydrated: true, theme: theme() });
  try {
    // the plan is derived: rebuild it from the saved settings, stays and order
    const st = useStore.getState();
    if (TRIP_STEPS.includes(st.step)) whenEngine(() => {
      try {
        useStore.getState().ensureTrip();
      } catch {
        useStore.getState().startOver();
      }
    });
  } catch {
    useStore.getState().startOver();
  }
}

/**
 * Write the state. On a full storage the caches are evicted (oldest first) and the write retried once. If it still
 * does not fit, the old (now stale) blob is removed rather than silently kept, and the UI is told so. Never writes a
 * partial state.
 */
export function writeState(s: State, store: Storage = sessionStorage): boolean {
  if (s.places.length === 0 && s.unresolved.length === 0) {
    store.removeItem(STORAGE_KEY);
    store.removeItem(HISTORY_KEY);
    return true;
  }
  let blob: string;
  try {
    blob = serializeState(s);
  } catch {
    return false;
  }
  try {
    store.setItem(STORAGE_KEY, blob);
    return true;
  } catch {
    /* quota: make room, once */
  }
  evictCaches(store);
  try {
    store.removeItem(HISTORY_KEY); // the trip itself matters more than its undo steps
    store.removeItem(PHOTOS_KEY);
    store.setItem(STORAGE_KEY, blob);
    return true;
  } catch {
    try {
      store.removeItem(STORAGE_KEY);
    } catch {
      /* ignore */
    }
    return false;
  }
}

/**
 * Write the undo history next to the trip. A full storage first trims it (newest steps kept) and finally drops it;
 * it never makes the trip itself fail to save. Returns whether it is stored (or empty).
 */
export function writeHistory(store: Storage = sessionStorage): boolean {
  for (let i = 0; i < 8; i++) {
    const h = useHistory.getState();
    try {
      if (h.past.length + h.future.length === 0) store.removeItem(HISTORY_KEY);
      else store.setItem(HISTORY_KEY, serializeHistory(h));
      return true;
    } catch {
      if (!trimHistory()) break;
    }
  }
  try {
    store.removeItem(HISTORY_KEY);
  } catch {
    /* ignore */
  }
  return false;
}

export function startPersisting(): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = (): void => {
    timer = undefined;
    if (!enabled) return;
    const s = useStore.getState();
    if (!s.hydrated) return;
    let ok = false;
    try {
      ok = writeState(s);
    } catch {
      ok = true; // storage unavailable (private mode): nothing to report, the trip lives in memory
    }
    if (ok === s.persistFailed) s.setPersistFailed(!ok);
    if (ok) {
      try {
        writeHistory();
      } catch {
        /* storage unavailable */
      }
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
  useHistory.subscribe((h, prev) => {
    if (h.past === prev.past && h.future === prev.future) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(flush, DEBOUNCE_MS);
  });
  addEventListener('pagehide', () => timer && flush());
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && timer && flush());
}
