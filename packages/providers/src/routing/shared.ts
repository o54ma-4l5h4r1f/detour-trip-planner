import { ProviderError, coordKey, sha256Hex } from '../core';
import type { PairQuery, PairResult, RoutingNode, RoutingProvider } from './types';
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

export const NO_PAIR: PairResult = { walkSec: Infinity, driveSec: Infinity, walkM: Infinity, driveM: Infinity };

/**
 * Greedily pack pair indices (in the given order) into rectangles: every group has
 * |sources| x |targets| <= maxCells and |sources u targets| <= maxNodes. Order the pairs so that
 * neighbours are adjacent (consecutive legs, or spatially sorted) for efficient packing.
 */
export function packPairs(
  pairs: { from: string; to: string }[],
  idx: number[],
  maxCells: number,
  maxNodes = Infinity,
): number[][] {
  const groups: number[][] = [];
  let cur: number[] = [];
  let src = new Set<string>();
  let tgt = new Set<string>();
  for (const i of idx) {
    const { from, to } = pairs[i]!;
    const s2 = src.has(from) ? src.size : src.size + 1;
    const t2 = tgt.has(to) ? tgt.size : tgt.size + 1;
    const union = new Set([...src, ...tgt, from, to]).size;
    if (cur.length && (s2 * t2 > maxCells || union > maxNodes)) {
      groups.push(cur);
      cur = [];
      src = new Set();
      tgt = new Set();
    }
    cur.push(i);
    src.add(from);
    tgt.add(to);
  }
  if (cur.length) groups.push(cur);
  return groups;
}

/** `pairs` for a provider that only has `matrix`: chunks the nodes of the queries into <= MAX_MATRIX_NODES calls. */
export async function pairsViaMatrix(p: RoutingProvider, queries: PairQuery[]): Promise<PairResult[]> {
  const out: PairResult[] = queries.map(() => ({ ...NO_PAIR }));
  const groups = packPairs(
    queries.map((q) => ({ from: q.from.id, to: q.to.id })),
    queries.map((_, i) => i),
    Infinity,
    MAX_MATRIX_NODES,
  );
  for (const g of groups) {
    const nodes = new Map<string, RoutingNode>();
    for (const i of g) {
      nodes.set(queries[i]!.from.id, queries[i]!.from);
      nodes.set(queries[i]!.to.id, queries[i]!.to);
    }
    const list = [...nodes.values()];
    const at = new Map(list.map((n, k) => [n.id, k]));
    const m = await p.matrix(list);
    for (const i of g) {
      const a = at.get(queries[i]!.from.id)!;
      const b = at.get(queries[i]!.to.id)!;
      const q = queries[i]!;
      out[i] = {
        walkSec: q.walk ? orInf(m.walkSec[a]?.[b]) : Infinity,
        walkM: q.walk ? orInf(m.walkM[a]?.[b]) : Infinity,
        driveSec: q.drive ? orInf(m.driveSec[a]?.[b]) : Infinity,
        driveM: q.drive ? orInf(m.driveM[a]?.[b]) : Infinity,
      };
    }
  }
  return out;
}
