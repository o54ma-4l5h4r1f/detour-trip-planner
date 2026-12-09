import type { KeyValueCache } from '@detour/providers';

/** Minimal subset of the Web Storage API we need (lets tests inject a fake). */
export interface StorageLike {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface SessionCacheOptions {
  /** Defaults to globalThis.sessionStorage; when unavailable the cache is a silent no-op. */
  storage?: StorageLike | null;
  /** Cache name: keys live under `detour:c:<name>:` (letters, digits, dashes). Every cache needs its own. */
  name?: string;
  /** Raw key prefix (tests). Prefer `name`; it must end with ':' and never be a bare `detour:`. */
  prefix?: string;
  /** Total size cap in characters (about bytes for ASCII). Default 3 MB. */
  maxBytes?: number;
  /** Injected clock in ms (default Date.now). */
  now?: () => number;
}

interface Entry {
  v: string;
  /** Expiry, ms epoch. */
  e: number;
  /** Written at, ms epoch (eviction order). */
  t: number;
}

/** Every cache entry of the app lives under this namespace; app state, flags and the theme never do. */
export const CACHE_NS = 'detour:c:';
/** Keys that are never cache entries, even when they look like one. */
const NOT_CACHE = ['detour:state:', CACHE_NS];

const prefixOf = (opts: SessionCacheOptions): string => {
  if (opts.prefix !== undefined) {
    if (!opts.prefix.endsWith(':') || opts.prefix === 'detour:' || opts.prefix === CACHE_NS || 'detour:state:'.startsWith(opts.prefix)) {
      throw new Error(`SessionCache prefix ${opts.prefix} would overlap app state`);
    }
    return opts.prefix;
  }
  const name = opts.name ?? 'default';
  if (!/^[a-z0-9-]+$/.test(name)) throw new Error(`SessionCache name ${name} is not valid`);
  return `${CACHE_NS}${name}:`;
};

const defaultStorage = (): StorageLike | null => {
  try {
    const s = (globalThis as { sessionStorage?: StorageLike }).sessionStorage;
    return s ?? null;
  } catch {
    return null; // access can throw in sandboxed iframes
  }
};

/**
 * KeyValueCache on top of sessionStorage with TTL and a size cap (oldest written entries are
 * evicted first). Never throws: quota errors, corrupt entries and a missing storage degrade to
 * cache misses. Data lives only for the browser session.
 */
export class SessionCache implements KeyValueCache {
  private storage: StorageLike | null;
  private prefix: string;
  private maxBytes: number;
  private now: () => number;
  /** key -> { size, t }, built lazily from storage. */
  private index: Map<string, { size: number; t: number }> | null = null;
  private total = 0;

  constructor(opts: SessionCacheOptions = {}) {
    this.storage = opts.storage === undefined ? defaultStorage() : opts.storage;
    this.prefix = prefixOf(opts);
    this.maxBytes = opts.maxBytes ?? 3_000_000;
    this.now = opts.now ?? Date.now;
  }

  async get(key: string): Promise<string | null> {
    const st = this.storage;
    if (!st) return null;
    try {
      const raw = st.getItem(this.prefix + key);
      if (raw === null) return null;
      const e = JSON.parse(raw) as Entry;
      if (typeof e.e !== 'number' || typeof e.v !== 'string' || e.e <= this.now()) {
        this.drop(key);
        return null;
      }
      return e.v;
    } catch {
      this.drop(key);
      return null;
    }
  }

  async put(key: string, value: string, ttlSeconds: number): Promise<void> {
    const st = this.storage;
    if (!st) return;
    const t = this.now();
    const raw = JSON.stringify({ v: value, e: t + ttlSeconds * 1000, t } satisfies Entry);
    if (raw.length > this.maxBytes) return;
    try {
      const idx = this.load(st);
      this.drop(key);
      this.evictFor(raw.length);
      for (let attempt = 0; attempt < 20; attempt++) {
        try {
          st.setItem(this.prefix + key, raw);
          idx.set(key, { size: raw.length, t });
          this.total += raw.length;
          return;
        } catch {
          // Quota exceeded: drop the oldest entry and retry; give up when empty.
          if (!this.evictOldest()) return;
        }
      }
    } catch {
      /* storage unusable: behave as a miss next time */
    }
  }

  /** Remove everything this cache wrote. */
  clear(): void {
    const st = this.storage;
    if (!st) return;
    try {
      for (const k of [...this.load(st).keys()]) this.drop(k);
    } catch {
      /* ignore */
    }
  }

  private load(st: StorageLike): Map<string, { size: number; t: number }> {
    if (this.index) return this.index;
    const idx = new Map<string, { size: number; t: number }>();
    let total = 0;
    for (let i = 0; i < st.length; i++) {
      const full = st.key(i);
      if (!full || !full.startsWith(this.prefix)) continue;
      const raw = st.getItem(full);
      if (raw === null) continue;
      let t = 0;
      try {
        t = (JSON.parse(raw) as Entry).t ?? 0;
      } catch {
        /* corrupt: oldest */
      }
      idx.set(full.slice(this.prefix.length), { size: raw.length, t });
      total += raw.length;
    }
    this.index = idx;
    this.total = total;
    return idx;
  }

  private drop(key: string): void {
    const st = this.storage;
    if (!st) return;
    try {
      st.removeItem(this.prefix + key);
    } catch {
      /* ignore */
    }
    const e = this.index?.get(key);
    if (e) {
      this.total -= e.size;
      this.index!.delete(key);
    }
  }

  private evictOldest(): boolean {
    const idx = this.index;
    if (!idx || idx.size === 0) return false;
    let oldest: string | null = null;
    let ot = Infinity;
    for (const [k, v] of idx) {
      if (v.t < ot) {
        ot = v.t;
        oldest = k;
      }
    }
    if (oldest === null) return false;
    this.drop(oldest);
    return true;
  }

  private evictFor(incoming: number): void {
    while (this.total + incoming > this.maxBytes && this.evictOldest()) {
      /* keep evicting */
    }
  }
}

const storageOf = (storage?: StorageLike | null): StorageLike | null => (storage === undefined ? defaultStorage() : storage);

const keysOf = (st: StorageLike): string[] => {
  const keys: string[] = [];
  for (let i = 0; i < st.length; i++) {
    const k = st.key(i);
    if (k) keys.push(k);
  }
  return keys;
};

const entryOf = (raw: string | null): Entry | null => {
  if (raw === null) return null;
  try {
    const e = JSON.parse(raw) as Partial<Entry> | null;
    return e && typeof e === 'object' && typeof e.v === 'string' && typeof e.e === 'number' ? { v: e.v, e: e.e, t: typeof e.t === 'number' ? e.t : 0 } : null;
  } catch {
    return null;
  }
};

/**
 * Remove cache entries of the OLD scheme (a bare `detour:` prefix, `detour:osm:`, `detour:geo:`, ...) once.
 * Only keys that parse as a cache entry are removed, and `detour:state:*` and `detour:c:*` are never touched:
 * the saved trip, the lookup flags and the theme survive. Returns how many entries were removed.
 */
export function purgeLegacyCaches(storage?: StorageLike | null): number {
  const st = storageOf(storage);
  if (!st) return 0;
  let n = 0;
  try {
    for (const k of keysOf(st)) {
      if (!k.startsWith('detour:') || NOT_CACHE.some((p) => k.startsWith(p))) continue;
      if (entryOf(st.getItem(k))) {
        st.removeItem(k);
        n++;
      }
    }
  } catch {
    /* storage unusable */
  }
  return n;
}

/** Evict every cache entry (`detour:c:*`), oldest first, until `enough()` says stop. Used when a write hits the quota. */
export function evictCaches(storage?: StorageLike | null, enough: () => boolean = () => false): number {
  const st = storageOf(storage);
  if (!st) return 0;
  let n = 0;
  try {
    const rows = keysOf(st)
      .filter((k) => k.startsWith(CACHE_NS))
      .map((k) => ({ k, t: entryOf(st.getItem(k))?.t ?? 0 }))
      .sort((a, b) => a.t - b.t);
    for (const r of rows) {
      if (enough()) break;
      st.removeItem(r.k);
      n++;
    }
  } catch {
    /* ignore */
  }
  return n;
}
