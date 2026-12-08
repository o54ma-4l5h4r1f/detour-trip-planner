/** Wires the Enricher to the app: the store, the app's places provider, the shared reverse geocoder. */
import { createReverseGeocoder, type OsmPlacesProvider } from '@detour/providers';
import { SessionCache } from '../engine/sessionCache';
import { useStore } from '../state/store';
import { Enricher, type EnrichProvider } from './enrich';
import { getPlaces } from './places';
import { nominatimDetails } from './nominatimDetails';

/**
 * Background lookups are on for everyone. The one opt-out is `?enrich=off` in the URL, read once at startup and
 * remembered in sessionStorage['detour:enrich'] so later navigation within the session keeps it.
 */
export function enrichDisabled(search: string = location.search): boolean {
  let off = new URLSearchParams(search).get('enrich') === 'off';
  try {
    if (off) sessionStorage.setItem('detour:enrich', 'off');
    else off = sessionStorage.getItem('detour:enrich') === 'off';
  } catch {
    /* storage unavailable: the URL alone decides */
  }
  return off;
}

const provider: EnrichProvider = {
  reverseDetails: (ref, signal) => nominatimDetails(ref, signal),
  detailsBatch: (refs, opts) => {
    const p = getPlaces() as Partial<OsmPlacesProvider>;
    return typeof p.detailsBatch === 'function'
      ? p.detailsBatch(refs, opts)
      : Promise.all(refs.map((r) => getPlaces().details(r).catch(() => null)));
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
    createReverseGeocoder({ cache: new SessionCache({ prefix: 'detour:geo:', maxBytes: 600_000 }) }),
  ));
}

let wired = false;

/** Call once after hydrate(). Starts working on whatever the session already holds and follows changes. */
export function startEnrichment(): void {
  if (wired || enrichDisabled()) return;
  wired = true;
  const e = getEnricher();
  let timer: ReturnType<typeof setTimeout> | undefined;
  useStore.subscribe((s, prev) => {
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
