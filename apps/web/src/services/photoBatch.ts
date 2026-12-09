import type { Place } from '@detour/shared';
import { useStore, type State } from '../state/store';
import { inScope } from './enrich';
import { getEnricher } from './enrichRuntime';
import { lookupsAllowed } from './lookupGate';

const DONE = (s: string | undefined): boolean => s === 'done' || s === 'none';

/** The enricher's batched lookup (details + photos) still has to cover this place: per-card queries would duplicate it. */
function pending(s: State, p: Place): boolean {
  if (p.source === 'discover' || !p.coords || !inScope(s, p)) return false;
  if (DONE(s.enrich[p.id]?.details)) return false;
  return getEnricher().getStatus().tracks.details !== 'stopped';
}

/**
 * null when no batch is pending for the place; else a promise for the place as the batch left it
 * (undefined when lookups were switched off meanwhile).
 */
export function batchSettled(place: Place): Promise<Place | undefined> | null {
  if (!lookupsAllowed() || !pending(useStore.getState(), place)) return null;
  return new Promise((resolve) => {
    const check = (s: State): boolean => {
      if (!lookupsAllowed(s)) return resolve(undefined), true;
      if (!pending(s, place)) return resolve(s.places.find((x) => x.id === place.id) ?? place), true;
      return false;
    };
    const unsub = useStore.subscribe((s) => {
      if (check(s)) unsub();
    });
    // the enricher's own status (a stopped details track) is not a store change: poll it cheaply
    const iv = setInterval(() => {
      if (check(useStore.getState())) (clearInterval(iv), unsub());
    }, 2000);
  });
}
