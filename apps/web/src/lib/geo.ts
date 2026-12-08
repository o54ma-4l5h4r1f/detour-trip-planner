import type { LatLng, Place } from '@detour/shared';

type Ring = number[][];
export type CountryGeometry =
  | { type: 'Polygon'; coordinates: Ring[] }
  | { type: 'MultiPolygon'; coordinates: Ring[][] };

export interface WorldFeature {
  type: 'Feature';
  properties: { code: string; name?: string };
  geometry: CountryGeometry;
}
export interface WorldCollection {
  type: 'FeatureCollection';
  features: WorldFeature[];
}

/** bbox = [west, south, east, north]. */
export interface PreparedCountry {
  code: string;
  bbox: [number, number, number, number];
  polygons: Ring[][];
}

export function prepareWorld(world: WorldCollection): PreparedCountry[] {
  return world.features.map((f) => {
    const polygons = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
    let w = Infinity;
    let s = Infinity;
    let e = -Infinity;
    let n = -Infinity;
    for (const poly of polygons) {
      for (const [x, y] of poly[0] ?? []) {
        if (x === undefined || y === undefined) continue;
        if (x < w) w = x;
        if (x > e) e = x;
        if (y < s) s = y;
        if (y > n) n = y;
      }
    }
    return { code: f.properties.code, bbox: [w, s, e, n], polygons };
  });
}

/** Ray casting against one ring. */
export function pointInRing(lng: number, lat: number, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    if (!a || !b) continue;
    const [xi, yi] = a as [number, number];
    const [xj, yj] = b as [number, number];
    if (yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Polygon = [outer, ...holes]. */
export function pointInPolygon(lng: number, lat: number, poly: Ring[]): boolean {
  const [outer, ...holes] = poly;
  if (!outer || !pointInRing(lng, lat, outer)) return false;
  return !holes.some((h) => pointInRing(lng, lat, h));
}

const inBbox = (lng: number, lat: number, b: PreparedCountry['bbox'], pad = 0): boolean =>
  lng >= b[0] - pad && lng <= b[2] + pad && lat >= b[1] - pad && lat <= b[3] + pad;

/** Approximate distance in degrees from a point to a segment (longitude scaled by cos(lat)). */
function segDist(px: number, py: number, a: number[], b: number[], k: number): number {
  const ax = (a[0] ?? 0) * k;
  const ay = a[1] ?? 0;
  const bx = (b[0] ?? 0) * k;
  const by = b[1] ?? 0;
  const dx = bx - ax;
  const dy = by - ay;
  const len = dx * dx + dy * dy;
  const t = len === 0 ? 0 : Math.max(0, Math.min(1, ((px * k - ax) * dx + (py - ay) * dy) / len));
  return Math.hypot(px * k - (ax + t * dx), py - (ay + t * dy));
}

function distanceToCountry(lng: number, lat: number, c: PreparedCountry): number {
  const k = Math.cos((lat * Math.PI) / 180);
  let best = Infinity;
  for (const poly of c.polygons) {
    const ring = poly[0] ?? [];
    for (let i = 1; i < ring.length; i++) {
      const a = ring[i - 1];
      const b = ring[i];
      if (!a || !b) continue;
      const d = segDist(lng, lat, a, b, k);
      if (d < best) best = d;
    }
  }
  return best;
}

export const COAST_TOLERANCE_DEG = 0.25;

/** Country containing the point; falls back to the nearest country whose bbox is within the tolerance. */
export function countryAt(
  p: LatLng,
  countries: PreparedCountry[],
  tolerance = COAST_TOLERANCE_DEG,
): string | undefined {
  const { lat, lng } = p;
  for (const c of countries) {
    if (!inBbox(lng, lat, c.bbox)) continue;
    if (c.polygons.some((poly) => pointInPolygon(lng, lat, poly))) return c.code;
  }
  let best: { code: string; d: number } | undefined;
  for (const c of countries) {
    if (!inBbox(lng, lat, c.bbox, tolerance)) continue;
    const d = distanceToCountry(lng, lat, c);
    if (d <= tolerance && (!best || d < best.d)) best = { code: c.code, d };
  }
  return best?.code;
}

/** Returns new place objects with `countryCode` filled where it was missing. */
export function resolveCountries(places: Place[], countries: PreparedCountry[]): Place[] {
  return places.map((pl) => {
    if (pl.countryCode || !pl.coords) return pl;
    const code = countryAt(pl.coords, countries);
    return code ? { ...pl, countryCode: code } : pl;
  });
}
