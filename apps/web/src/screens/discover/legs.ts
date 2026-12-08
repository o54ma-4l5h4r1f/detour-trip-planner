import type { LatLng } from '@detour/shared';
import { straightLineLeg } from '@detour/planner';
import { fmtDist, fmtDur } from '../../engine';

/** One travel estimate (or real value) between two points, in seconds and metres. */
export interface RawLeg {
  walkSec: number;
  driveSec: number;
  walkM: number;
  driveM: number;
  /** From the routing service rather than straight-line distance. */
  real: boolean;
}
export type LegSource = (a: LatLng, b: LatLng) => RawLeg;

export const estimateLeg: LegSource = (a, b) => {
  const l = straightLineLeg(a, b);
  return { walkSec: l.walkSec, driveSec: l.driveSec, walkM: l.m, driveM: l.m, real: false };
};

export interface LegInfo {
  mode: 'walk' | 'drive';
  min: number;
  m: number;
  real: boolean;
}

/** Walk when it is within the trip's walking limit, otherwise drive. */
export function legInfo(src: LegSource, a: LatLng, b: LatLng, walkLimitMin: number): LegInfo {
  const l = src(a, b);
  const walk = l.walkSec / 60 <= walkLimitMin;
  return walk
    ? { mode: 'walk', min: l.walkSec / 60, m: l.walkM, real: l.real }
    : { mode: 'drive', min: l.driveSec / 60, m: l.driveM, real: l.real };
}

/** Prototype legTxt: "Walk 12 min · 850 m". */
export const legText = (l: LegInfo): string => `${l.mode === 'walk' ? 'Walk' : 'Drive'} ${fmtDur(Math.max(1, l.min))} · ${fmtDist(l.m)}`;
