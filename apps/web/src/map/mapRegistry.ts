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
