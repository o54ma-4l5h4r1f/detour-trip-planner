import { ProviderError, coordKey, sha256Hex } from '../core';
import type { RoutingNode } from './types';
import { MAX_MATRIX_NODES, MAX_ROUTE_POINTS } from './types';

export const ROUTING_TTL = 30 * 86400;
/** Upper bound on sources x destinations per table request (ORS public limit is 3500). */
export const MAX_ROUTES_PER_CALL = 3000;

export function checkNodes(nodes: RoutingNode[]): void {
  if (nodes.length < 1 || nodes.length > MAX_MATRIX_NODES) {
    throw new ProviderError(400, 'bad_request', `nodes must have 1..${MAX_MATRIX_NODES} items`);
  }
}
export function checkPoints(points: [number, number][]): void {
  if (points.length < 2 || points.length > MAX_ROUTE_POINTS) {
    throw new ProviderError(400, 'bad_request', `points must have 2..${MAX_ROUTE_POINTS} items`);
  }
}

/** Coordinates rounded to 5 decimals as [lng, lat] numbers. */
export const lngLat = (lat: number, lng: number): [number, number] => [
  Number(coordKey(lng, 5)),
  Number(coordKey(lat, 5)),
];

export const hashKey = async (prefix: string, profile: string, coords: [number, number][]): Promise<string> =>
  `${prefix}:${await sha256Hex(`${profile}|${coords.map((p) => p.join(',')).join(';')}`)}`;

/** Rows per upstream call so that rows x n stays under the route budget. */
export const rowsPerCall = (n: number): number => Math.max(1, Math.floor(MAX_ROUTES_PER_CALL / n));

export const orInf = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : Infinity);
