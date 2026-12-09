/**
 * Google Maps directions URLs ("Open day in Google Maps"), built from coordinates (never names) so they always resolve.
 * Documented form: https://developers.google.com/maps/documentation/urls/get-started#directions-action
 *   https://www.google.com/maps/dir/?api=1&origin=..&destination=..&waypoints=a|b|c&travelmode=driving|walking
 * Google documents at most 9 waypoints for this form (more are ignored): longer days are split into consecutive links
 * that share their split point (the end of part 1 is the start of part 2).
 */
import type { LatLng } from '@detour/shared';
import { safeHttpUrl } from '../safeUrl';

export const MAX_WAYPOINTS = 9;
export type TravelMode = 'driving' | 'walking';

export interface RoutePoint {
  coords: LatLng;
}
/** One leg between consecutive points; `legs[i]` joins `points[i]` and `points[i + 1]`. */
export interface RouteInput {
  points: LatLng[];
  /** Mode of the leg that ends at points[i + 1]. */
  legModes: Array<'walk' | 'drive'>;
}

export interface MapsLink {
  /** Absolute URL, already passed through safeHttpUrl. */
  url: string;
  /** "Part 1" ... only when the day was split. */
  part: number;
  parts: number;
  mode: TravelMode;
  /** Number of waypoints (0..9). */
  waypoints: number;
}

const ll = (c: LatLng): string => `${Number(c.lat.toFixed(6))},${Number(c.lng.toFixed(6))}`;
const BASE = 'https://www.google.com/maps/dir/?api=1';

/** One directions URL. Commas and pipes are percent-encoded; empty waypoints are left out. */
export function directionsUrl(origin: LatLng, destination: LatLng, waypoints: readonly LatLng[], mode: TravelMode): string | null {
  const parts = [`origin=${encodeURIComponent(ll(origin))}`, `destination=${encodeURIComponent(ll(destination))}`];
  if (waypoints.length > 0) parts.push(`waypoints=${encodeURIComponent(waypoints.slice(0, MAX_WAYPOINTS).map(ll).join('|'))}`);
  parts.push(`travelmode=${mode}`);
  return safeHttpUrl(`${BASE}&${parts.join('&')}`) ?? null;
}

const modeOf = (modes: readonly ('walk' | 'drive')[]): TravelMode => (modes.length > 0 && modes.every((m) => m === 'walk') ? 'walking' : 'driving');

/**
 * The links of one day: origin = first point (start stay), destination = last point (end stay), the stops in between as
 * waypoints. More than 9 stops: consecutive parts of at most 10 legs, each part starting where the previous one ended.
 * A part is "walking" when every leg in it is walked, else "driving". Fewer than two points: no link.
 */
export function dayLinks(r: RouteInput): MapsLink[] {
  const n = r.points.length;
  if (n < 2) return [];
  const step = MAX_WAYPOINTS + 1;
  const spans: Array<[number, number]> = [];
  for (let s = 0; s < n - 1; s += step) spans.push([s, Math.min(s + step, n - 1)]);
  const out: MapsLink[] = [];
  spans.forEach(([a, b], i) => {
    const mode = modeOf(r.legModes.slice(a, b));
    const way = r.points.slice(a + 1, b);
    const url = directionsUrl(r.points[a]!, r.points[b]!, way, mode);
    if (url) out.push({ url, part: i + 1, parts: spans.length, mode, waypoints: way.length });
  });
  return out;
}

/** One leg ("Navigate"): from its start to its end in the leg's own mode. */
export function legLink(from: LatLng, to: LatLng, mode: 'walk' | 'drive'): string | null {
  return directionsUrl(from, to, [], mode === 'walk' ? 'walking' : 'driving');
}

export const linkLabel = (l: Pick<MapsLink, 'part' | 'parts'>): string => (l.parts > 1 ? `Part ${l.part}` : 'Open day in Google Maps');
