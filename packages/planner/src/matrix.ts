import { haversineM } from '@detour/shared';
import type { LatLng, TravelMatrix } from '@detour/shared';

export interface StraightLineOptions {
  /** Road/footpath detour factor applied to the great-circle distance. Default 1.3. */
  detourFactor?: number;
  /** Walking speed. Default 4.8 km/h. */
  walkKmh?: number;
  /** Driving speed for very short hops (city traffic). Default 25 km/h. */
  minDriveKmh?: number;
  /** Driving speed approached on long legs. Default 70 km/h. */
  maxDriveKmh?: number;
  /** Fixed overhead per drive (pickup, parking). Default 240 s. */
  driveOverheadSec?: number;
}

export interface StraightLineLeg {
  m: number;
  walkSec: number;
  driveSec: number;
}

/** Average driving speed for a leg of `km`: ~25 km/h for short city hops, rising towards ~70 km/h. */
export function driveKmh(km: number, minKmh = 25, maxKmh = 70): number {
  return minKmh + (maxKmh - minKmh) * (1 - Math.exp(-km / 20));
}

export function straightLineLeg(a: LatLng, b: LatLng, opts: StraightLineOptions = {}): StraightLineLeg {
  const detour = opts.detourFactor ?? 1.3;
  const walkKmh = opts.walkKmh ?? 4.8;
  const overhead = opts.driveOverheadSec ?? 240;
  const m = Math.round(haversineM(a, b) * detour);
  if (m === 0) return { m: 0, walkSec: 0, driveSec: 0 };
  const km = m / 1000;
  const walkSec = Math.round((km / walkKmh) * 3600);
  const driveSec = Math.round((km / driveKmh(km, opts.minDriveKmh, opts.maxDriveKmh)) * 3600 + overhead);
  return { m, walkSec, driveSec };
}

/** Fallback travel matrix from coordinates only (no routing service). */
export function straightLineMatrix(
  nodes: { id: string; coords: LatLng }[],
  opts: StraightLineOptions = {},
): TravelMatrix {
  const n = nodes.length;
  const mk = (): number[][] => Array.from({ length: n }, () => new Array<number>(n).fill(0));
  const walkSec = mk();
  const driveSec = mk();
  const walkM = mk();
  const driveM = mk();
  for (let i = 0; i < n; i++) {
    const a = nodes[i]!;
    for (let j = i + 1; j < n; j++) {
      const b = nodes[j]!;
      const leg = straightLineLeg(a.coords, b.coords, opts);
      walkSec[i]![j] = walkSec[j]![i] = leg.walkSec;
      driveSec[i]![j] = driveSec[j]![i] = leg.driveSec;
      walkM[i]![j] = walkM[j]![i] = leg.m;
      driveM[i]![j] = driveM[j]![i] = leg.m;
    }
  }
  return { ids: nodes.map((x) => x.id), walkSec, driveSec, walkM, driveM };
}
