import type { Place } from '@detour/shared';
import { useStore, type State } from '../state/store';
import { inScope } from './enrich';
import { getEnricher } from './enrichRuntime';
import { lookupsAllowed } from './lookupGate';

const DONE = (s: string | undefined): boolean => s === 'done' || s === 'none';

/** The place's details are not going to change any more: finished (done / none) or never covered by the enricher. */
export function detailsFinal(place: Place): boolean {
  const s = useStore.getState();
  const cur = s.places.find((x) => x.id === place.id) ?? place;
  if (cur.source === 'discover' || !cur.coords || !inScope(s, cur)) return true;
  return DONE(s.enrich[cur.id]?.details);
}

/**
 * The enricher's batched lookup (details + photos) is still expected to cover this place: per-card queries would
 * duplicate it. Not so while the enricher is paused, hidden or stopped (the card then goes on by itself), or when the
 * place is not in its scope.
 */
function pending(s: State, p: Place): boolean {
  if (p.source === 'discover' || !p.coords || !inScope(s, p)) return false;
  if (DONE(s.enrich[p.id]?.details)) return false;
  const rt = getEnricher().getStatus();
  return !rt.paused && !rt.hidden && rt.tracks.details !== 'stopped';
}

/**
 * null when no batch is pending for the place; else a promise for the place as the batch left it
 * (undefined when lookups were switched off meanwhile).
 */
export function batchSettled(place: Place): Promise<Place | undefined> | null {
  if (!lookupsAllowed() || !pending(useStore.getState(), place)) return null;
  return new Promise((resolve) => {
    let unsubStore = (): void => undefined;
    let unsubRt = (): void => undefined;
    let over = false;
    const finish = (v: Place | undefined): void => {
      if (over) return;
      over = true;
      unsubStore();
      unsubRt();
      resolve(v);
    };
    const check = (s: State): void => {
      if (!lookupsAllowed(s)) finish(undefined);
      else if (!pending(s, place)) finish(s.places.find((x) => x.id === place.id) ?? place);
    };
    unsubStore = useStore.subscribe((s) => check(s));
    // the enricher's own status (paused, hidden, a stopped details track) is not a store change: it has its own subscription
    unsubRt = getEnricher().subscribe(() => check(useStore.getState()));
  });
}
