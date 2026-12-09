/** Wires the Enricher to the app: the store, the app's places provider, the shared reverse geocoder. */
import { createReverseGeocoder, type CompositePlacesProvider } from '@detour/providers';
import { SessionCache } from '../engine/sessionCache';
import { forcedOff } from '../state/lookupFlags';
import { useStore, type State } from '../state/store';
import { Enricher, type EnrichProvider } from './enrich';
import { getKeyless } from './places';
import { lookupsAllowed, resolveAllowed } from './lookupGate';

/**
 * Background lookups follow the user's choice (Trip menu switch, one-time notice in Explore). The one forced opt-out is
 * `?enrich=off` in the URL, read once at startup and remembered in sessionStorage['detour:enrich'].
 */
export const enrichDisabled = forcedOff;

/** Lookups may run: the one gate (switch on, not forced off, notice answered with OK). */
export const lookupsActive = (s: Pick<State, 'lookups'>): boolean => lookupsAllowed(s);

/**
 * Saved places go through the composite provider's keyless path (Wikidata, Wikipedia, Nominatim reverse; a short
 * silent Overpass try only when a mirror answered recently). Overpass trouble is never reported to the user.
 */
const provider: EnrichProvider = {
  detailsBatch: (refs, opts) => {
    const p = getKeyless() as Partial<CompositePlacesProvider>;
    if (typeof p.detailsBatch !== 'function') return Promise.all(refs.map((r) => getKeyless().details(r).catch(() => null)));
    const { signal, photos, onPlace, width } = opts;
    return p.detailsBatch(refs, {
      ...(signal ? { signal } : {}),
      ...(photos !== undefined ? { photos } : {}),
      ...(onPlace ? { onPlace: (u) => onPlace({ index: u.index, place: u.place, final: u.final }) } : {}),
      ...(width ? { width } : {}),
      maxNominatim: 40,
      overpass: 'auto',
      overpassBudgetMs: 10_000,
    });
  },
};

let enricher: Enricher | null = null;

/** The one enricher of the app. */
export function getEnricher(): Enricher {
  return (enricher ??= new Enricher(
    {
      get: () => useStore.getState(),
      apply: (b) => useStore.getState().applyEnrichment(b),
    },
    provider,
    createReverseGeocoder({ cache: new SessionCache({ name: 'geo', maxBytes: 600_000 }) }),
  ));
}

let wired = false;

/** Call once after hydrate(). Starts working on whatever the session already holds and follows changes. */
export function startEnrichment(): void {
  if (wired) return;
  wired = true;
  const e = getEnricher();
  e.setEnabled(lookupsActive(useStore.getState()));
  e.setResolveEnabled(resolveAllowed(useStore.getState()));
  let timer: ReturnType<typeof setTimeout> | undefined;
  useStore.subscribe((s, prev) => {
    if (s.lookups !== prev.lookups) {
      e.setEnabled(lookupsActive(s));
      e.setResolveEnabled(resolveAllowed(s));
    }
    if (Object.keys(prev.enrich).length > 0 && Object.keys(s.enrich).length === 0 && s.places !== prev.places) {
      e.stop(); // a new import / start over: forget everything in flight
      e.start();
      return;
    }
    if (s.places !== prev.places || s.unresolved !== prev.unresolved || s.countries !== prev.countries || s.cities !== prev.cities) {
      clearTimeout(timer);
      timer = setTimeout(() => e.poke(), 250); // re-prioritise on selection changes, coalesced
    }
  });
  document.addEventListener('visibilitychange', () => e.setHidden(document.visibilityState === 'hidden'));
  e.start();
}
