import type L from 'leaflet';

/** The app's one Leaflet map, shared with layers that live outside MapView (Discover). */
let current: L.Map | null = null;
const subs = new Set<(m: L.Map | null) => void>();

export const getMap = (): L.Map | null => current;
export function setMap(m: L.Map | null): void {
  current = m;
  for (const f of [...subs]) f(m);
}
/** Calls `fn` now (when the map exists) and whenever it is created or removed. */
export function onMap(fn: (m: L.Map | null) => void): () => void {
  subs.add(fn);
  if (current) fn(current);
  return () => subs.delete(fn);
}

const removed = new WeakSet<L.Map>();
/** False once `disposeMap` ran: async callbacks (timers, RAF, promises) must not touch a removed map. */
export const isMapAlive = (m: L.Map | null | undefined): m is L.Map => !!m && !removed.has(m);

/**
 * Tear a map down safely: stop running animations (flyTo/panBy/zoom), drop every listener, then remove it.
 * Leaflet keeps a 250 ms "zoom transition end" timer that would otherwise act on the removed map.
 */
export function disposeMap(m: L.Map): void {
  if (removed.has(m)) return;
  removed.add(m);
  m.stop();
  m.closePopup();
  Object.assign(m, { _animatingZoom: false });
  m.off();
  m.remove();
}
