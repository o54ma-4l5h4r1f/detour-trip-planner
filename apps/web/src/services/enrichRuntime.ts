/** Wires the Enricher to the app: the store, the app's places provider, the shared reverse geocoder. */
import { createReverseGeocoder, type OsmPlacesProvider } from '@detour/providers';
import { SessionCache } from '../engine/sessionCache';
import { useStore } from '../state/store';
import { Enricher, type EnrichProvider } from './enrich';
import { getPlaces } from './places';
import { nominatimDetails } from './nominatimDetails';

/**
 * `sessionStorage['detour:enrich']`: 'off' disables background lookups, 'on' enables them under browser automation
 * (automated browsers are off by default so unrelated tests never touch the public servers).
 */
const disabled = (): boolean => {
  try {
    const v = sessionStorage.getItem('detour:enrich');
    return v === 'off' || (v !== 'on' && navigator.webdriver === true);
  } catch {
    return false;
  }
};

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
  if (wired || disabled()) return;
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
