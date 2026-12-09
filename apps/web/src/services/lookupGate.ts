/**
 * THE gate for every online lookup about the user's saved places (types, hours, city names, photos): allowed only when
 * the switch is on, `?enrich=off` did not force it off, and the one-time notice in Explore was answered with OK.
 * Discover's own nearby search, routing, weather and exchange rates are not lookups about saved places and stay outside.
 */
import { useStore, type State } from '../state/store';
import type { LookupFlags } from '../state/lookupFlags';

export const lookupsAllowedFor = (l: LookupFlags): boolean => l.on && !l.forcedOff && l.ack;

export const lookupsAllowed = (s: Pick<State, 'lookups'> = useStore.getState()): boolean => lookupsAllowedFor(s.lookups);

/**
 * Explicit by-name resolution ("Find on map"): the click itself authorises Nominatim searches for the names clicked
 * (and nothing else: no details, city names or photos, and the notice stays unanswered). The Trip-menu switch OFF and
 * `?enrich=off` still mean no network lookups at all: an explicit click does not override them.
 */
export const resolveAllowedFor = (l: LookupFlags): boolean => l.on && !l.forcedOff;

export const resolveAllowed = (s: Pick<State, 'lookups'> = useStore.getState()): boolean => resolveAllowedFor(s.lookups);

export const useResolveAllowed = (): boolean => useStore((s) => resolveAllowedFor(s.lookups));

/** The notice is on screen and unanswered (lookups are waiting for the user). */
export const lookupsWaiting = (l: LookupFlags): boolean => l.on && !l.forcedOff && !l.ack;

export const useLookupsAllowed = (): boolean => useStore((s) => lookupsAllowedFor(s.lookups));

/** Calls `cb` whenever the gate closes (switch turned off). Returns the unsubscribe. */
export function onLookupsClosed(cb: () => void): () => void {
  return useStore.subscribe((s, prev) => {
    if (lookupsAllowedFor(prev.lookups) && !lookupsAllowedFor(s.lookups)) cb();
  });
}
