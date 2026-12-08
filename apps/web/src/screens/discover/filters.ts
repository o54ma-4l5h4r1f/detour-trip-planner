import type { Category } from '@detour/shared';

export type SortKey = 'best' | 'rating' | 'reviews' | 'popularity' | 'near' | 'name';

/** Discover filters: persisted with the session so leaving and returning keeps them. */
export interface DiscoverFilters {
  q: string;
  types: Partial<Record<Category, boolean>>;
  /** Popularity at least (0..90), for providers without ratings. */
  minPop: number;
  /** Rating at least (3..4.9), for providers with ratings. */
  minR: number;
  /** Number of ratings at least. */
  minN: number;
  price: Record<string, boolean>;
  /** Kilometres from the stay. */
  dist: number;
  late: boolean;
  indoor: boolean;
  near: boolean;
  hideAdded: boolean;
  sort: SortKey;
  /** "More filters" disclosure is open. */
  more: boolean;
}

export const DEFAULT_FILTERS: DiscoverFilters = {
  q: '',
  types: {},
  minPop: 0,
  minR: 4,
  minN: 0,
  price: {},
  dist: 4,
  late: false,
  indoor: false,
  near: false,
  hideAdded: false,
  sort: 'best',
  more: false,
};

/** The types Discover offers (no hotels, transport or "other"). */
export const DISCOVER_TYPES: readonly Category[] = ['food', 'cafe', 'viewpoint', 'nature', 'water', 'culture', 'shopping', 'activity'];

export const DIST_MIN = 0.5;
export const DIST_MAX = 12;

const SORTS: readonly SortKey[] = ['best', 'rating', 'reviews', 'popularity', 'near', 'name'];
const num = (v: unknown, lo: number, hi: number, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
const bool = (v: unknown, d: boolean): boolean => (typeof v === 'boolean' ? v : d);

/** Anything read back from storage becomes a valid filter set. */
export function normalizeFilters(x: unknown): DiscoverFilters {
  const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
  const d = DEFAULT_FILTERS;
  const rec = (v: unknown): Record<string, boolean> => {
    const out: Record<string, boolean> = {};
    if (v && typeof v === 'object') for (const [k, b] of Object.entries(v)) if (b === true) out[k] = true;
    return out;
  };
  return {
    q: typeof o.q === 'string' ? o.q : d.q,
    types: Object.fromEntries(Object.entries(rec(o.types)).filter(([k]) => (DISCOVER_TYPES as readonly string[]).includes(k))),
    minPop: num(o.minPop, 0, 90, d.minPop),
    minR: num(o.minR, 3, 4.9, d.minR),
    minN: num(o.minN, 0, 100000, d.minN),
    price: rec(o.price),
    dist: num(o.dist, DIST_MIN, DIST_MAX, d.dist),
    late: bool(o.late, d.late),
    indoor: bool(o.indoor, d.indoor),
    near: bool(o.near, d.near),
    hideAdded: bool(o.hideAdded, d.hideAdded),
    sort: SORTS.includes(o.sort as SortKey) ? (o.sort as SortKey) : d.sort,
    more: bool(o.more, d.more),
  };
}
