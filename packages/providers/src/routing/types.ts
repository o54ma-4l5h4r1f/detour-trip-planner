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

export interface RoutingProvider {
  /** Walk + drive matrices. Unreachable pairs are Infinity. */
  matrix(nodes: RoutingNode[]): Promise<TravelMatrix>;
  route(mode: Mode, points: [number, number][]): Promise<RouteResult>;
}
