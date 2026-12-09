import type { LatLng, Mode, TravelMatrix } from '@detour/shared';
import type { RouteLeg } from '@detour/shared/src/api';

export interface RoutingNode extends LatLng {
  id: string;
}

export interface RouteResult {
  durationSec: number;
  distanceM: number;
  /** [lat, lng] polyline. */
  geometry: [number, number][];
  legs: RouteLeg[];
}

export const MAX_MATRIX_NODES = 60;
export const MAX_ROUTE_POINTS = 25;

/** One directed pair to time; `walk` / `drive` say which modes are wanted (the others are not requested). */
export interface PairQuery {
  from: RoutingNode;
  to: RoutingNode;
  walk: boolean;
  drive: boolean;
}

/** Cells of one PairQuery. Infinity = not requested, unreachable, or beyond the provider's distance cap. */
export interface PairResult {
  walkSec: number;
  driveSec: number;
  walkM: number;
  driveM: number;
}

export interface RoutingProvider {
  /** Walk + drive matrices. Unreachable pairs are Infinity. */
  matrix(nodes: RoutingNode[]): Promise<TravelMatrix>;
  /**
   * Optional: time only the listed directed pairs (results in the same order). Cost is proportional
   * to the pairs asked for, not to nodes squared; pairs beyond the provider's own distance caps are
   * not requested and come back Infinity.
   */
  pairs?(queries: PairQuery[]): Promise<PairResult[]>;
  route(mode: Mode, points: [number, number][]): Promise<RouteResult>;
}
