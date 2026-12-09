/**
 * THE gate for every online lookup about the user's saved places (types, hours, city names, photos): allowed only when
 * the switch is on, `?enrich=off` did not force it off, and the one-time notice in Explore was answered with OK.
 * Discover's own nearby search, routing, weather and exchange rates are not lookups about saved places and stay outside.
 */
import { useStore, type State } from '../state/store';
import type { LookupFlags } from '../state/lookupFlags';

export const lookupsAllowedFor = (l: LookupFlags): boolean => l.on && !l.forcedOff && l.ack;

export const lookupsAllowed = (s: Pick<State, 'lookups'> = useStore.getState()): boolean => lookupsAllowedFor(s.lookups);

/** The notice is on screen and unanswered (lookups are waiting for the user). */
export const lookupsWaiting = (l: LookupFlags): boolean => l.on && !l.forcedOff && !l.ack;

export const useLookupsAllowed = (): boolean => useStore((s) => lookupsAllowedFor(s.lookups));

/** Calls `cb` whenever the gate closes (switch turned off). Returns the unsubscribe. */
export function onLookupsClosed(cb: () => void): () => void {
  return useStore.subscribe((s, prev) => {
    if (lookupsAllowedFor(prev.lookups) && !lookupsAllowedFor(s.lookups)) cb();
  });
}
